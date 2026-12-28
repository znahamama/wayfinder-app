// @vitest-environment jsdom
// Looking at a drive in the itinerary shows its part of the route on the map: with the mouse on the
// drive, with the keyboard in the card of the stop that it leads to. In the real App.
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LatLngPoint, PlanTurnResponse } from '@wayfinder/shared';
import { legSegments, type MapRoute } from '../../src/map/planningMap';
import { COLOR, LEG_STYLE, ROUTE_STYLE } from '../../src/ui/tokens';
import { mappedAlternatives, noFeasiblePlan } from '../fixtures/increment2';
import { mountApp, pass, press, unmountApp } from '../navigationHelpers';
import { pickStart, plan, planningApi } from '../planning/planningHelpers';
import { encode } from './encode';
import { bubbles, lines, marker } from './mapMock';

vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
});
vi.mock('@vis.gl/react-google-maps', async () => (await import('./mapMock')).mapMock());
afterEach(unmountApp);

/** Hundredths of a degree from a corner of St. John's: north, then east. */
const at = (north: number, east: number): LatLngPoint => ({
  lat: Number((47.5 + north / 100).toFixed(5)),
  lng: Number((-52.8 + east / 100).toFixed(5)),
});
const KINDS = ['origin', 'stop', 'destination'] as const;
function route(path: LatLngPoint[], places: LatLngPoint[], stops = places.length - 2): MapRoute {
  return {
    key: 'r',
    encodedPolyline: encode(path),
    waypoints: places.map((place, i) => ({
      kind: KINDS[i === 0 ? 0 : i === places.length - 1 ? 2 : 1],
      ...place,
    })),
    arrivalIso: '2026-12-19T19:41:00.000Z',
    stops: Array.from({ length: stops }, () => ({
      name: 'Stop',
      category: 'fuel' as const,
      arrivalIso: '2026-12-19T19:30:00.000Z',
    })),
  };
}
const rounded = (legs: LatLngPoint[][]) =>
  legs.map((leg) =>
    leg.map(({ lat, lng }) => [
      Number(((lat - 47.5) * 100).toFixed(1)),
      Number(((lng + 52.8) * 100).toFixed(1)),
    ]),
  );

describe('the road of each drive', () => {
  it('is the route, cut at every stop, in travel order', () => {
    const road = [at(0, 0), at(0, 2), at(0, 4), at(3, 4)];
    expect(rounded(legSegments(route(road, [at(0, 0), at(0, 2), at(1, 4), at(3, 4)])))).toEqual([
      [
        [0, 0],
        [0, 2],
      ],
      [
        [0, 2],
        [0, 4],
        [1, 4],
      ],
      [
        [1, 4],
        [3, 4],
      ],
    ]);
  });

  it('is cut where the road is nearest to a stop beside it', () => {
    const legs = legSegments(route([at(0, 0), at(0, 4)], [at(0, 0), at(0.1, 1), at(0, 4)]));
    expect(rounded(legs)).toEqual([
      [
        [0, 0],
        [0, 1],
      ],
      [
        [0, 1],
        [0, 4],
      ],
    ]);
  });

  it('goes in on one drive and out on the next, on a road that is driven twice', () => {
    const road = [at(0, 0), at(0, 2), at(2, 2), at(0, 2), at(0, 4)];
    const legs = legSegments(route(road, [at(0, 0), at(2, 2), at(0, 4)]));
    expect(rounded(legs)).toEqual([
      [
        [0, 0],
        [0, 2],
        [2, 2],
      ],
      [
        [2, 2],
        [0, 2],
        [0, 4],
      ],
    ]);
  });

  it('is the whole route without a stop, and unknown when the places are not those of the plan', () => {
    const road = [at(0, 0), at(0, 4)];
    expect(legSegments(route(road, road))).toHaveLength(1);
    expect(legSegments(route(road, [at(0, 0), at(0, 2), at(0, 4)], 2))).toEqual([]);
    expect(legSegments(route(road, []))).toEqual([]);
    expect(legSegments({ ...route(road, road), encodedPolyline: '' })).toEqual([[]]);
  });
});

/** Two stops, and a different number of points on each drive, so that a test can tell them apart. */
const PLACES = [at(0, 0), at(0, 2), at(3, 2), at(3, 6)];
const ROAD = [
  ...[at(0, 0), at(0, 2)],
  ...[at(1, 2), at(3, 2)],
  ...[at(3, 3), at(3, 4), at(3, 5), at(3, 6)],
];
/** The points of each drive on ROAD. */
const DRIVES = [2, 3, 5];
function onRoad(): PlanTurnResponse {
  const answer = mappedAlternatives();
  const { encodedPolyline, waypoints } = route(ROAD, PLACES);
  const place = <T extends { route: typeof answer.route }>(variant: T): T => ({
    ...variant,
    route: { ...variant.route, encodedPolyline, waypoints },
  });
  return { ...place(answer), alternatives: answer.alternatives.map(place) };
}
async function start(answer = onRoad()) {
  const api = planningApi(answer);
  mountApp();
  await pickStart();
  await plan('Avalon Mall with a gas stop and a coffee');
  return api;
}
const drives = () => [...document.querySelectorAll<HTMLElement>('.wf-leg')];
const cards = () => [...document.querySelectorAll<HTMLElement>('.wf-it-card')];
const button = (i: number) => cards()[i]?.querySelector('button');
/** The drive that stands out on the map. Null when none does. */
function shown(): number | null {
  const found = lines().filter((line) => line.dataset.color === COLOR['accent-strong']);
  expect(found.length).toBeLessThan(2);
  return found[0] ? DRIVES.indexOf(Number(found[0].dataset.line)) : null;
}
/** A real pointer moves more than once, and each time to somewhere else. */
const hover = (element: HTMLElement | undefined) =>
  act(() => {
    for (const clientX of [1, 2]) {
      element?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX }));
    }
  });
const leave = (element: HTMLElement | undefined) =>
  act(() => void element?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })));

describe('on the map', () => {
  it('shows the drive under the mouse, over its route, and nothing else changes', async () => {
    const api = await start();
    const before = api.calls.length;
    const drawn = lines().map((line) => line.outerHTML);
    expect(shown()).toBeNull();
    for (const [i, drive] of drives().entries()) {
      hover(drive);
      expect(shown()).toBe(i);
      expect(document.querySelector('.wf-stop-pin--focused, .wf-pin--dimmed')).toBeNull();
      leave(drive);
      expect(shown()).toBeNull();
    }
    hover(drives()[1]);
    expect(
      lines()
        .filter((_, i) => i < drawn.length)
        .map((line) => line.outerHTML),
    ).toEqual(drawn);
    expect(api.calls).toHaveLength(before);
  });

  it('is wider than the route, on top of it, and lets clicks through', () => {
    expect(LEG_STYLE.strokeWeight).toBeGreaterThan(ROUTE_STYLE.selected.strokeWeight);
    expect(LEG_STYLE.zIndex).toBeGreaterThan(ROUTE_STYLE.selected.zIndex);
    expect(LEG_STYLE.clickable).toBe(false);
  });

  it('shows the drive that leads to the card with the focus, also to the destination', async () => {
    await start();
    for (const i of [0, 1, 2]) {
      act(() => button(i)?.focus());
      expect(shown()).toBe(i);
    }
    act(() => button(2)?.blur());
    expect(shown()).toBeNull();
    // The focus goes to the map: the stop stays raised for the click, the drive does not.
    act(() => button(0)?.focus());
    act(() => marker('Stop 1').focus());
    expect(shown()).toBeNull();
    expect(marker('Stop 1').querySelector('.wf-stop-pin--focused')).not.toBeNull();
  });

  it('prefers the mouse, and goes back to the focus after it', async () => {
    await start();
    act(() => button(0)?.focus());
    hover(drives()[2]);
    expect(shown()).toBe(2);
    leave(drives()[2]);
    expect(shown()).toBe(0);
    // The mouse on a card is about its stop, not about the drive.
    act(() => button(0)?.blur());
    hover(cards()[1]);
    expect(shown()).toBeNull();
  });

  it('is gone with another plan and on Review, and does not come back', async () => {
    await start();
    hover(drives()[1]);
    act(() => bubbles()[1]?.click());
    expect(shown()).toBeNull();
    act(() => bubbles()[0]?.click());
    expect(shown()).toBeNull();
    hover(drives()[1]);
    expect(shown()).toBe(1);
    await press('Review trip');
    expect(shown()).toBeNull();
    hover(drives()[1]);
    expect(shown()).toBeNull();
    await press('Back to plans');
    expect(shown()).toBeNull();
  });

  it('shows nothing when the places on the map are not those of the plan', async () => {
    const answer = onRoad();
    if (answer.kind !== 'plan') throw new Error('no plan');
    await start({ ...answer, route: { ...answer.route, waypoints: [] } });
    hover(drives()[1]);
    expect(shown()).toBeNull();
  });

  it('works in an option of "no plan fits" as well', async () => {
    const answer = noFeasiblePlan();
    const [option] = answer.options;
    if (!option) throw new Error('no option');
    const { encodedPolyline, waypoints } = route(ROAD, [PLACES[0]!, PLACES[1]!, PLACES[3]!]);
    const placed = {
      ...option,
      route: { ...option.route, encodedPolyline, waypoints: [...waypoints] },
    };
    await start({ ...answer, options: [placed] });
    await press('See this plan');
    await pass();
    hover(drives()[0]);
    expect(lines().map((line) => line.dataset.color)).toContain(COLOR['accent-strong']);
  });
});

it('adds no place to tab to, and nothing to read', async () => {
  await start();
  for (const drive of drives()) {
    expect(drive.getAttribute('aria-hidden')).toBe('true');
    expect(drive.matches('[tabindex], [role], [title]')).toBe(false);
    expect(drive.querySelector('button, a, [tabindex]')).toBeNull();
  }
  for (const card of cards()) expect(card.matches('[tabindex], [role]')).toBe(false);
});
