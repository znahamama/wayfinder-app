// @vitest-environment jsdom
// The planning map: where bubbles sit, which route is on top, what a bubble does, and which map
// controls each scope sets. Google is mocked in mapMock.tsx.
import { act } from 'react';
import { AdvancedMarker, Polyline } from '@vis.gl/react-google-maps';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlanningOverlay } from '../../src/map/PlanningOverlay';
import {
  MIN_SPAN_M,
  framePoints,
  manualRoute,
  markersOf,
  metresBetween,
  midpointByLength,
  placeBubbles,
  roadGaps,
  withMinimumSpan,
  type MapRoute,
  type PlanningMapModel,
} from '../../src/map/planningMap';
import { MapView, PLANNING_CONTROLS, TRIP_CONTROLS } from '../../src/MapView';
import { NavigationOverlay } from '../../src/NavigationOverlay';
import { COLOR, ROUTE_STYLE } from '../../src/ui/tokens';
import { fuelCafePlan, mappedPlan } from '../fixtures/increment2';
import { cleanup, css, render, rule } from '../ui/helpers';
import {
  bubbles,
  clickableLines,
  clickableMarkers,
  dottedLines,
  edges,
  lines,
  marker,
} from './mapMock';

// MapView reads the key when its module loads, so the stub must come before every import. It never
// depends on a local .env, which CI does not have.
vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
});

const mapProps: Record<string, unknown>[] = [];
vi.mock('@vis.gl/react-google-maps', async () => {
  const { mapMock } = await import('./mapMock');
  return mapMock((props) => mapProps.push(props));
});
afterEach(() => {
  cleanup();
  mapProps.length = 0;
});

// Three points on a line of latitude: 0→1 is three times as long as 1→2.
const LINE = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';
const route = (key: string, arrivalIso: string): MapRoute => ({
  key,
  encodedPolyline: LINE,
  waypoints: [
    { kind: 'origin', lat: 38.5, lng: -120.2 },
    { kind: 'stop', lat: 40.7, lng: -120.95 },
    { kind: 'destination', lat: 43.252, lng: -126.453 },
  ],
  arrivalIso,
  destinationName: 'Avalon <b>Mall</b>',
});
const ZONE = 'America/St_Johns';

describe('the map model', () => {
  it('puts the midpoint halfway along the path by length, not by vertex', () => {
    const path = [
      { lat: 0, lng: 0 },
      { lat: 0, lng: 3 },
      { lat: 0, lng: 4 },
    ];
    const mid = midpointByLength(path);
    expect(mid?.lat).toBeCloseTo(0);
    expect(mid?.lng).toBeCloseTo(2, 5);
    expect(midpointByLength([])).toBeNull();
    expect(midpointByLength([{ lat: 1, lng: 2 }])).toEqual({ lat: 1, lng: 2 });
    expect(metresBetween({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(111_195, -2);
  });

  it('numbers the stops of the selected plan from its waypoints', () => {
    expect(markersOf(route('a', '2026-12-19T19:30:00.000Z')).map((m) => m.title)).toEqual([
      'Start',
      'Stop 1',
      'Destination',
    ]);
  });

  it('makes the manual route a single plan', () => {
    const { route: preview } = fuelCafePlan();
    expect(manualRoute(preview)).toMatchObject({
      key: preview.routeRef,
      arrivalIso: preview.etaIso,
      encodedPolyline: preview.encodedPolyline,
    });
    expect(manualRoute(preview).destinationName).toBeUndefined();
    expect(manualRoute(preview, 'Signal Hill').destinationName).toBe('Signal Hill');
  });
});

describe('where the time bubbles sit', () => {
  type Path = { lat: number; lng: number }[];
  /** Metres from a point to the nearest of many points along a path. */
  const off = (at: Path[number] | null | undefined, path: Path) => {
    if (!at) throw new Error('no bubble');
    const along = path.slice(1).flatMap((b, i) => {
      const a = path[i] ?? b;
      return Array.from({ length: 1001 }, (_, n) => ({
        lat: a.lat + ((b.lat - a.lat) * n) / 1000,
        lng: a.lng + ((b.lng - a.lng) * n) / 1000,
      }));
    });
    return Math.min(...along.map((point) => metresBetween(at, point)));
  };
  // On the equator, 0.1 of a degree is about 11 km. The first route is 11 km wide.
  const straight: Path = [
    { lat: 0, lng: 0 },
    { lat: 0, lng: 0.1 },
  ];
  /** The same road, with its own way over the last tenth. */
  const sharing: Path = [
    { lat: 0, lng: 0 },
    { lat: 0, lng: 0.09 },
    { lat: 0.01, lng: 0.1 },
  ];
  const lngs = (places: ReturnType<typeof placeBubbles>) => places.map((at) => at?.lng);

  it('keeps two routes that share most of a road apart, each on its own route', () => {
    const [first, second] = placeBubbles([straight, sharing]);
    expect(first).toEqual(midpointByLength(straight));
    if (!first || !second) throw new Error('no bubble');
    expect(metresBetween(first, second)).toBeGreaterThan(0.22 * 11_000);
    expect(off(first, straight)).toBeLessThan(20);
    expect(off(second, sharing)).toBeLessThan(20);
  });

  it('spreads three identical routes along the road', () => {
    // Everything from 30 to 70 % is too close to 50 %, so 20 and then 80 %.
    const [a, b, c] = lngs(placeBubbles([straight, straight, straight]));
    expect(a).toBeCloseTo(0.05, 6);
    expect(b).toBeCloseTo(0.02, 6);
    expect(c).toBeCloseTo(0.08, 6);
  });

  it('takes the point furthest from the others when none is far enough', () => {
    const short: Path = [
      { lat: 0, lng: 0.045 },
      { lat: 0, lng: 0.055 },
    ];
    // 20 and 80 % are equally far from the middle: the first of them.
    expect(lngs(placeBubbles([straight, short]))[1]).toBeCloseTo(0.047, 6);
  });

  it('gives a zero-length route its one point, and an empty one no bubble', () => {
    const point = { lat: 1, lng: 2 };
    expect(placeBubbles([[point, point], [point]])).toEqual([point, point]);
    expect(placeBubbles([straight, [], straight])[1]).toBeNull();
    expect(placeBubbles([straight])).toEqual([midpointByLength(straight)]);
  });
});

describe('the planning overlay', () => {
  const model = (patch: Partial<PlanningMapModel> = {}): PlanningMapModel => ({
    routes: [
      route('a', '2026-12-19T19:30:00.000Z'),
      route('b', '2026-12-19T19:34:00.000Z'),
      route('c', '2026-12-19T19:41:00.000Z'),
    ],
    selected: 1,
    timeZone: ZONE,
    ...patch,
  });

  it('draws every route, the selected one on top in the accent colour', () => {
    render(<PlanningOverlay model={model()} />);
    const lines = [...document.querySelectorAll<HTMLElement>('[data-line]')];
    expect(lines.map((l) => l.dataset.color)).toEqual([
      ROUTE_STYLE.other.strokeColor,
      ROUTE_STYLE.selected.strokeColor,
      ROUTE_STYLE.other.strokeColor,
    ]);
    expect(Number(lines[1]?.dataset.z)).toBeGreaterThan(Number(lines[0]?.dataset.z));
  });

  it('has a soft edge under the chosen route only, over the others, that takes no click', () => {
    render(<PlanningOverlay model={model({ onSelect: vi.fn() })} />);
    expect(edges()).toHaveLength(1);
    const [edge, other, chosen] = [edges()[0], lines()[0], lines()[1]];
    expect(edge?.dataset.color).toBe(COLOR['route-edge']);
    expect(edge?.dataset.takesClicks).toBe('false');
    expect(Number(edge?.dataset.weight)).toBeGreaterThan(Number(chosen?.dataset.weight));
    const z = [other, edge, chosen].map((line) => Number(line?.dataset.z));
    expect(z).toEqual([...new Set(z)].sort((a, b) => a - b));
  });

  it('puts a bubble with the minutes on each route that selects it, as a button named by its plan', () => {
    const onSelect = vi.fn();
    const labels = ['Irving Oil', 'Costa', 'Without a stop'];
    const times = ['16 min', '20 min', '1 h 5 min'];
    const routes = model().routes.map((r, i) => ({
      ...r,
      label: labels[i] ?? '',
      tripTime: times[i] ?? '',
    }));
    render(<PlanningOverlay model={model({ routes, onSelect })} />);
    expect(bubbles().map((b) => b.textContent)).toEqual(times);
    expect(bubbles().map((b) => b.getAttribute('aria-label'))).toEqual([
      'Select Irving Oil, 16 min, arrives 4:00 PM NT',
      'Costa, selected, 20 min, arrives 4:04 PM NT',
      'Select Without a stop, 1 h 5 min, arrives 4:11 PM NT',
    ]);
    for (const bubble of bubbles()) {
      expect(bubble.getAttribute('role')).toBe('button');
      expect(bubble.querySelector('button, [tabindex]')).toBeNull();
      expect(bubble.closest('[aria-hidden]')).toBeNull();
      expect(bubble.querySelector('[aria-hidden]')).toBeNull();
    }
    expect(bubbles()[1]?.querySelector('.wf-bubble--selected')).not.toBeNull();
    act(() => bubbles()[2]?.querySelector<HTMLElement>('.wf-bubble')?.click());
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(2);
  });

  it('catches a marker without onClick: no click reaches its content', () => {
    const onSelect = vi.fn();
    const content = <button onClick={onSelect}>4:00 PM NT</button>;
    const at = { lat: 0, lng: 0 };
    render(<AdvancedMarker position={at}>{content}</AdvancedMarker>);
    act(() => document.querySelector('button')?.click());
    expect(onSelect).not.toHaveBeenCalled();
    expect(clickableMarkers()).toHaveLength(0);
    cleanup();
    render(
      <AdvancedMarker position={at} onClick={onSelect}>
        4:00 PM NT
      </AdvancedMarker>,
    );
    act(() => clickableMarkers()[0]?.click());
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('keeps every bubble in its place, whichever plan is selected', () => {
    // Three different roads: LINE, its first leg, and its second leg from the same start.
    const roads = [LINE, '_p~iF~ps|U_ulLnnqC', '_p~iF~ps|U_mqNvxq`@'];
    const routes = model().routes.map((r, i) => ({ ...r, encodedPolyline: roads[i] ?? LINE }));
    const at = [0, 1, 2].map((selected) => {
      render(<PlanningOverlay model={model({ routes, selected, onSelect: vi.fn() })} />);
      const places = bubbles().map((b) => b.dataset.at);
      cleanup();
      return places;
    });
    expect(new Set(at[0]).size).toBe(3);
    expect(at[1]).toEqual(at[0]);
    expect(at[2]).toEqual(at[0]);
  });

  it('makes every line select its plan, but no line of a single route', () => {
    const onSelect = vi.fn();
    render(<PlanningOverlay model={model({ onSelect })} />);
    expect(clickableLines()).toEqual(lines());
    for (const line of lines()) act(() => line.click());
    expect(onSelect.mock.calls).toEqual([[0], [1], [2]]);
    cleanup();
    const routes = [route('a', '2026-12-19T19:30:00Z')];
    render(<PlanningOverlay model={model({ routes, selected: 0, onSelect })} />);
    expect(lines()).toHaveLength(1);
    expect(clickableLines()).toHaveLength(0);
  });

  it('catches a line without onClick: a click on it does nothing', () => {
    const onSelect = vi.fn();
    render(<Polyline path={[]} strokeColor={COLOR.accent} />);
    act(() => lines()[0]?.click());
    expect(clickableLines()).toHaveLength(0);
    cleanup();
    render(<Polyline path={[]} strokeColor={COLOR.accent} onClick={onSelect} />);
    act(() => lines()[0]?.click());
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('shows only the selected plan’s markers, and its destination name as text', () => {
    render(<PlanningOverlay model={model()} />);
    const titled = [...document.querySelectorAll('[data-marker]')]
      .map((m) => m.getAttribute('data-marker'))
      .filter(Boolean);
    expect(titled).toEqual(['Start', 'Stop 1', 'Destination']);
    expect(document.querySelector('.wf-pin-name')?.textContent).toBe('Avalon <b>Mall</b>');
    expect(document.querySelector('.wf-pin-name b')).toBeNull();
  });

  it('draws no bubble for a single route, and only the start before there is one', () => {
    render(
      <PlanningOverlay
        model={model({ routes: [route('a', '2026-12-19T19:30:00Z')], selected: 0 })}
      />,
    );
    expect(document.querySelector('.wf-bubble-hit')).toBeNull();
    cleanup();
    render(
      <PlanningOverlay
        model={model({ routes: [], selected: 0, origin: { lat: 47.5, lng: -52.7 } })}
      />,
    );
    expect(document.querySelectorAll('[data-line]')).toHaveLength(0);
    expect(
      [...document.querySelectorAll('[data-marker]')].map((m) => m.getAttribute('data-marker')),
    ).toEqual(['Start']);
  });
});

describe('map controls', () => {
  const view = (navigation: boolean) => (
    <MapView
      planning={null}
      navigation={navigation ? ({} as never) : null}
      onUnavailable={() => undefined}
      onDrawn={() => undefined}
    />
  );

  it('turns Google’s controls off while planning and in the trip view', () => {
    render(view(false));
    expect(mapProps.at(-1)).toMatchObject(PLANNING_CONTROLS);
    expect(Object.values(PLANNING_CONTROLS)).toEqual([false, false, false, false]);
    expect(Object.keys(TRIP_CONTROLS)).toEqual(Object.keys(PLANNING_CONTROLS));
    expect(Object.values(TRIP_CONTROLS)).toEqual([false, false, false, false]);
    render(view(true));
    expect(mapProps.at(-1)).toMatchObject(TRIP_CONTROLS);
  });
});

describe('the manual route', () => {
  it('draws with the same 6 px accent line as a planned route', () => {
    const preview = {
      routeRef: 'r1',
      encodedPolyline: LINE,
      waypoints: route('x', '2026-12-19T20:00:00.000Z').waypoints,
      etaIso: '2026-12-19T20:00:00.000Z',
    } as unknown as Parameters<typeof manualRoute>[0];
    const model: PlanningMapModel = {
      routes: [manualRoute(preview, 'Avalon Mall')],
      selected: 0,
      timeZone: 'America/St_Johns',
    };
    const line = render(<PlanningOverlay model={model} />).querySelector('[data-line]');
    expect(line?.getAttribute('data-color')).toBe(COLOR.accent);
    expect(line?.getAttribute('data-weight')).toBe('6');
  });
});

describe('the trip map', () => {
  const navigation = {
    route: {
      revision: 1,
      encodedPolyline: LINE,
      distanceMeters: 2000,
      source: 'google_routes_traffic_aware' as const,
      stops: [
        { seq: 0, lat: 40.7, lng: -120.95 },
        { seq: 1, lat: 43.252, lng: -126.453 },
      ],
    },
    position: { lat: 39, lng: -120, accuracyM: 8 },
  };

  it('keeps the geometry, weight and order of the line, in the accent colour', () => {
    const line = render(<NavigationOverlay navigation={navigation} />).querySelector('[data-line]');
    expect(line?.getAttribute('data-line')).toBe('3');
    expect(line?.getAttribute('data-color')).toBe(COLOR.accent);
    expect(line?.getAttribute('data-weight')).toBe('6');
    expect(line?.getAttribute('data-opacity')).toBe('0.85');
  });

  it('has no line to click', () => {
    render(<NavigationOverlay navigation={navigation} />);
    expect(lines()).toHaveLength(1);
    expect(clickableLines()).toHaveLength(0);
  });

  it('styles the markers like the planning map', () => {
    const shown = render(
      <NavigationOverlay navigation={{ ...navigation, destinationName: 'Avalon Mall' }} />,
    );
    const marker = (title: string) => shown.querySelector(`[data-marker="${title}"] > span`);
    expect(marker('Stop 1')?.className).toBe('wf-pin wf-pin--stop');
    expect(marker('Stop 1')?.textContent).toBe('1');
    expect(marker('Destination')?.className).toBe('wf-pin wf-pin--destination');
    expect(marker('Destination')?.textContent).toBe('Avalon Mall');
    expect(marker('Destination')?.querySelector('svg')).not.toBeNull();
    expect(marker('Your position')?.className).toBe('wf-pin wf-pin--position');
    expect(shown.querySelector('[data-marker="Your position"]')?.getAttribute('data-z')).toBe('10');
    expect(shown.querySelector('.marker, .marker-stop, .marker-position')).toBeNull();
  });
});

describe('what the map frames', () => {
  const origin = { lat: 47.57, lng: -52.73 };
  const pin = (number: number, lat: number) => ({
    number,
    name: `Place ${number}`,
    position: { lat, lng: -52.7 },
  });
  const model = (patch: Partial<PlanningMapModel>): PlanningMapModel => ({
    routes: [],
    selected: 0,
    timeZone: ZONE,
    ...patch,
  });

  it('is the start and every located result, or the selected route with its waypoints', () => {
    const results = [pin(1, 47.5), pin(3, 47.6)];
    expect(framePoints(model({ origin, results }))).toEqual([
      origin,
      { lat: 47.5, lng: -52.7 },
      { lat: 47.6, lng: -52.7 },
    ]);
    expect(framePoints(model({ origin }))).toEqual([origin]);
    const framed = framePoints(model({ routes: [route('a', '2026-12-19T19:30:00Z')], origin }));
    expect(framed).toContainEqual({ lat: 38.5, lng: -120.2 });
    expect(framed).toContainEqual({ lat: 43.252, lng: -126.453 });
    expect(framed).not.toContainEqual(origin);
  });

  it('never gets smaller than the minimum span, and leaves a larger one alone', () => {
    const near = [origin, { lat: origin.lat + 0.0002, lng: origin.lng }];
    const wide = withMinimumSpan(near);
    const [southWest, northEast] = wide.slice(-2);
    if (!southWest || !northEast) throw new Error('no corners');
    const northWest = { lat: northEast.lat, lng: southWest.lng };
    expect(metresBetween(southWest, northWest)).toBeCloseTo(MIN_SPAN_M, -1);
    expect(metresBetween(northWest, northEast)).toBeCloseTo(MIN_SPAN_M, -1);
    const far = [origin, { lat: 47.6, lng: -52.7 }];
    expect(withMinimumSpan(far)).toEqual(far);
    expect(withMinimumSpan([])).toEqual([]);
  });

  it('puts the lower number on top, and the highlighted pin above all', () => {
    const results = [pin(1, 47.5), pin(2, 47.5), pin(3, 47.5)];
    const z = (n: number) => Number(marker(`Result ${n}`).dataset.z);
    render(<PlanningOverlay model={model({ origin, results })} />);
    expect(z(1)).toBeGreaterThan(z(2));
    expect(z(2)).toBeGreaterThan(z(3));
    expect(marker('Result 2').dataset.at).toBe('47.5,-52.7'); // never moved off its place
    cleanup();
    render(<PlanningOverlay model={model({ origin, results, activeResult: 3 })} />);
    expect(z(3)).toBeGreaterThan(z(1));
  });
});

describe('the markers of a plan', () => {
  const plan = mappedPlan();
  const planned: MapRoute = {
    key: 'p',
    encodedPolyline: plan.route.encodedPolyline,
    waypoints: plan.route.waypoints,
    arrivalIso: plan.timing.arrivalIso,
    departIso: plan.timing.departIso,
    destinationName: 'Avalon Mall',
    stops: plan.stops.slice(0, -1),
  };
  const draw = (patch: Partial<PlanningMapModel> = {}, shown = planned) =>
    render(<PlanningOverlay model={{ routes: [shown], selected: 0, timeZone: ZONE, ...patch }} />);

  it('are the Start pill, each stop with its icon and order, and the named destination', () => {
    draw();
    const [start] = plan.route.waypoints;
    expect(marker('Start').dataset.at).toBe(`${start?.lat},${start?.lng}`);
    expect(marker('Start').querySelector('.wf-start-pill')?.textContent).toBe('Start');
    const fuel = marker('Stop 1, Iceberg Fuels, Gas station, arrive 3:34 PM NT');
    const cafe = marker('Stop 2, Kittiwake Coffee, Coffee, arrive 3:44 PM NT');
    expect(fuel.querySelector('.wf-stop-order')?.textContent).toBe('1');
    expect(cafe.querySelector('.wf-stop-order')?.textContent).toBe('2');
    const icon = (m: HTMLElement) => m.querySelector('svg')?.innerHTML;
    expect(icon(fuel)).toBeTruthy();
    expect(icon(fuel)).not.toBe(icon(cafe));
    expect(marker('Destination').textContent).toBe('Avalon Mall');
  });

  it('lie, from the bottom: lines, ends, bubbles, selected bubble, stops, focused stop', () => {
    const other = { ...planned, key: 'q' };
    draw({ routes: [planned, other], onStop: vi.fn(), focus: { pinned: null, hovered: 1 } });
    const z = (element: HTMLElement | undefined) => Number(element?.dataset.z);
    const [selected, grey] = lines().map(z);
    const [selectedBubble, bubble] = bubbles().map(z);
    const order = [
      z(dottedLines()[0]),
      grey,
      selected,
      z(marker('Start')),
      bubble,
      selectedBubble,
      z(marker('Stop 1')),
      z(marker('Stop 2')),
    ];
    expect(order).toEqual([...new Set(order)].sort((a, b) => Number(a) - Number(b)));
    expect(z(marker('Destination'))).toBe(z(marker('Start')));
    expect(document.querySelector('.wf-callout')).toBeNull();
  });

  it('leaves the sides of a bubble free: a stop takes clicks only on its circle', () => {
    const hit = rule(css('styles/planning.css'), '.wf-stop-hit');
    expect(hit).toMatch(/width: 32px;\s*height: 32px;/);
  });

  it('are plain numbers without a click when stops and waypoints do not line up', () => {
    const onStop = vi.fn();
    draw({ onStop }, { ...planned, stops: plan.stops.slice(0, 1) });
    expect(clickableMarkers()).toHaveLength(0);
    expect(marker('Stop 1').querySelector('.wf-pin--stop')?.textContent).toBe('1');
  });

  it('do nothing on the manual route, whose stops are plain numbers', () => {
    draw({}, manualRoute(plan.route, 'Avalon Mall'));
    expect(clickableMarkers()).toHaveLength(0);
    expect(marker('Start').querySelector('.wf-start-pill')).not.toBeNull();
    expect(marker('Stop 2').querySelector('.wf-pin--stop')?.textContent).toBe('2');
  });
});

describe('the gap between a place and the road', () => {
  const [first, last] = [
    { lat: 38.5, lng: -120.2 },
    { lat: 43.252, lng: -126.453 },
  ];
  /** LINE, with its start and destination this many metres north of its ends. */
  const away = (start: number, destination: number): MapRoute => ({
    ...route('a', '2026-12-19T19:30:00Z'),
    waypoints: [
      { kind: 'origin', lat: first.lat + start / 111_195, lng: first.lng },
      { kind: 'destination', lat: last.lat + destination / 111_195, lng: last.lng },
    ],
  });
  const draw = (...routes: MapRoute[]) =>
    render(
      <PlanningOverlay
        model={{ routes, selected: 0, timeZone: ZONE, onSelect: () => undefined }}
      />,
    );

  it('is a dotted line over 60 m at either end, and none under it', () => {
    draw(away(61, 59));
    const [start] = away(61, 59).waypoints;
    expect(dottedLines().map((l) => JSON.parse(l.dataset.dotted ?? '') as unknown)).toEqual([
      [{ lat: start?.lat, lng: start?.lng }, first],
    ]);
    // The marker stays on the place.
    expect(marker('Start').dataset.at).toBe(`${start?.lat},${start?.lng}`);
    expect(roadGaps(away(59, 61))).toHaveLength(1);
    expect(roadGaps(away(59, 61))[0]?.[0]).toEqual(last);
    expect(roadGaps(away(59, 59))).toEqual([]);
    expect(roadGaps(away(500, 500))).toHaveLength(2);
    expect(roadGaps({ ...away(500, 500), encodedPolyline: '' })).toEqual([]);
  });

  it('belongs to the selected route only, takes no clicks and says nothing', () => {
    const shown = draw(away(500, 500), { ...away(900, 900), key: 'b' });
    expect(dottedLines()).toHaveLength(2);
    for (const line of dottedLines()) {
      expect(line.dataset.takesClicks).toBe('false');
      expect(line.dataset.clickableLine).toBeUndefined();
      expect(line.textContent).toBe('');
    }
    expect(clickableLines()).toEqual(lines());
    expect(shown.textContent).not.toMatch(/\d m\b|km/);
  });

  it('is not drawn on the trip map', () => {
    render(
      <NavigationOverlay
        navigation={{
          route: {
            revision: 1,
            encodedPolyline: LINE,
            distanceMeters: 2000,
            source: 'google_routes_traffic_aware',
            stops: [{ seq: 0, lat: 44, lng: -127 }],
          },
          position: { lat: 39, lng: -120, accuracyM: 8 },
        }}
      />,
    );
    expect(lines()).toHaveLength(1);
    expect(dottedLines()).toHaveLength(0);
  });
});

describe('the look of the trip markers', () => {
  it('has not changed', () => {
    const sheet = css('styles/planning.css');
    const flat = (selector: string) => rule(sheet, selector).trim().replace(/\s+/g, ' ');
    expect(flat('.wf-pin')).toBe(
      'display: inline-flex; align-items: center; justify-content: center; gap: var(--wf-space-1); box-shadow: var(--wf-shadow-float); font: var(--wf-weight-medium) var(--wf-type-meta) var(--wf-font);',
    );
    expect(flat('.wf-pin--stop')).toBe(
      'width: 26px; height: 26px; border: 2px solid var(--wf-surface); border-radius: 50%; background: var(--wf-accent); color: var(--wf-surface);',
    );
    expect(flat('.wf-pin--destination')).toBe(
      'max-width: 180px; padding: var(--wf-space-1) var(--wf-space-3) var(--wf-space-1) var(--wf-space-2); border-radius: var(--wf-radius-pill); background: var(--wf-ink); color: var(--wf-surface);',
    );
  });
});
