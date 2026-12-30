// The planning map: every plan's route, the selected one on top in the accent colour, a bubble with
// its minutes on each when there is more than one, and the selected plan's markers. While a trip is planned, what
// is known of it so far (PlanningLive.tsx), and while a request is clarified the start and a numbered
// pin for each result. Must be a child of Map.
// While the camera follows a route only that route is drawn, with what is in PreviewStage.tsx.
// The trip view has its own overlay (NavigationOverlay), untouched by this one.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { AdvancedMarker, Polyline, useMap } from '@vis.gl/react-google-maps';
import { splitAt, trackOf, type LatLngPoint } from '@wayfinder/shared';
import {
  PREVIEW_ROUTE,
  arriveAt,
  bubbleTitle,
  kindLabel,
  resultTitle,
  stopOfCount,
  stopTitle,
} from '../lib/copy';
import { formatArrivalTime } from '../lib/format';
import { categoryIcon, Icon } from '../ui/Icon';
import { ringOnce } from '../ui/pulse';
import { prefersReducedMotion } from '../ui/reveal';
import {
  EDGE_STYLE,
  GAP_STYLE,
  LEG_STYLE,
  MOTION_MS,
  PREVIEW_STYLE,
  ROUTE_STYLE,
} from '../ui/tokens';
import { pixelOf, wordRoom, type WordRoom } from './planningCamera';
import { PlanningLive, Rings } from './PlanningLive';
import {
  decodeRoute,
  framePoints,
  legSegments,
  markersOf,
  pillSide,
  placeBubbles,
  placeKey,
  roadGaps,
  separateBubbles,
  withMinimumSpan,
  type MapMarker,
  type MapRoute,
  type PillSide,
  type PlanningMapModel,
  type Size,
  type StopFocus,
} from './planningMap';
import { inRect, visibleMapRect, type Insets } from './mapInsets';
import { PreviewStage } from './PreviewStage';
import { useFlyover } from './useFlyover';
import { useGrowth } from './useGrowth';
import { useLingering } from './useLingering';
import { useMapInsets } from './useMapFrame';
import { usePlanningCamera } from './usePlanningCamera';
import { useUserMoved } from './useUserMoved';

type Edges = Record<'left' | 'right' | 'top' | 'bottom', number>;
/** Between a stop and its callout, as in the styles. */
const CALLOUT_GAP = 4;
/** From the bottom, above the lines (0 to 2). A stop is never under a bubble. */
const Z = { marker: 5, bubble: 6, selectedBubble: 7, stop: 8, focusedStop: 9 } as const;
/** While planning: the two ends stand above the stops that were found between them. */
const LIVE_Z = { stop: Z.marker, destination: Z.bubble };
const CENTRE: [string, string] = ['50%', '50%'];
const FOOT: [string, string] = ['50%', '100%'];
/** The point of the destination's pill that is on its place. */
const PILL_ANCHOR: Record<PillSide, [string, string]> = {
  centre: ['50%', '100%'],
  left: ['100%', '100%'],
  right: ['0%', '100%'],
};
/** How far that moves the middle of the pill, in widths of it. */
const PILL_SHIFT: Record<PillSide, number> = { centre: 0, left: -0.5, right: 0.5 };
/** The width the styles allow a pill (.wf-pin--destination), for one that is not on screen. */
const MAX_PILL_PX = 180;
/** Of a bubble, and of a pill at either end, that is not drawn yet. */
const BUBBLE_SIZE: Size = { width: 64, height: 28 };
const PILL_SIZE: Size = { width: MAX_PILL_PX, height: 28 };
/** A stop's pin with the badge at its top right corner, and how far that moves its middle. */
const STOP_SIZE: Size = { width: 40, height: 40 };
const STOP_SHIFT = { x: 4, y: -4 };
/** The map says it is idle after a fit, except when the fit changed nothing. */
const IDLE_TIMEOUT_MS = 1000;

type StopMarker = Extract<MapMarker, { kind: 'stop' }>;

/** Moves the map by whole pixels: animated, or at once when the user asked for less motion. */
function moveMap(map: google.maps.Map, x: number, y: number): void {
  const centre = map.getCenter();
  const zoom = map.getZoom();
  const projection = map.getProjection();
  const point = centre && projection?.fromLatLngToPoint(centre);
  if (!prefersReducedMotion() || !point || zoom === undefined) return map.panBy(x, y);
  const scale = 2 ** zoom;
  const to = projection?.fromPointToLatLng(
    new google.maps.Point(point.x + x / scale, point.y + y / scale),
  );
  if (to) map.setCenter(to);
}

/** Where a callout opens from its stop, in classes. The first one is above it and centred. */
interface Opening {
  x: 'centre' | 'right' | 'left';
  below: boolean;
}
const ABOVE: Opening = { x: 'centre', below: false };

/**
 * The opening that keeps the callout in the free part of the map, or the nearest to that, and how far
 * it still sticks out. The first one wins where more have room. `at` is the marker's box and `box` the callout's, on the screen.
 */
export function openCallout(
  at: Edges,
  box: Size,
  free: Edges,
): Opening & { over: { x: number; y: number } } {
  const middle = (at.left + at.right) / 2;
  const past = (start: number, end: number, from: number, to: number) =>
    Math.min(0, start - from) || Math.max(0, end - to);
  const across = {
    centre: past(middle - box.width / 2, middle + box.width / 2, free.left, free.right),
    right: past(at.left, at.left + box.width, free.left, free.right),
    left: past(at.right - box.width, at.right, free.left, free.right),
  };
  const above = past(at.top - CALLOUT_GAP - box.height, at.top, free.top, free.bottom);
  const under = past(at.bottom, at.bottom + CALLOUT_GAP + box.height, free.top, free.bottom);
  const sides = ['centre', 'right', 'left'] as const;
  const x = sides.reduce((best, side) =>
    Math.abs(across[side]) < Math.abs(across[best]) ? side : best,
  );
  const below = Math.abs(under) < Math.abs(above);
  return { x, below, over: { x: across[x], y: below ? under : above } };
}

/** Says what the marker's title says, so it is neither a dialog nor announced, and takes no focus. */
function Callout(props: {
  /** The click it answers. */
  pinned: object;
  name: string;
  lines: string[];
}) {
  const map = useMap();
  const { calloutInsets } = useMapInsets();
  const box = useRef<HTMLSpanElement>(null);
  const moved = useRef<object | null>(null);
  const [opening, setOpening] = useState(ABOVE);
  // Once for each click, so that the user can drag the map afterwards.
  useLayoutEffect(() => {
    const marker = box.current?.parentElement;
    if (!map || !box.current || !marker) return;
    if (moved.current === props.pinned) return;
    moved.current = props.pinned;
    const frame = map.getDiv().getBoundingClientRect();
    const insets = calloutInsets();
    const { width, height } = box.current.getBoundingClientRect();
    const { x, below, over } = openCallout(
      marker.getBoundingClientRect(),
      { width, height },
      {
        left: frame.left + insets.left,
        right: frame.right - insets.right,
        top: frame.top + insets.top,
        bottom: frame.bottom - insets.bottom,
      },
    );
    setOpening({ x, below });
    if (over.x !== 0 || over.y !== 0) moveMap(map, over.x, over.y);
  }, [map, props.pinned]);
  const sides = [
    'wf-callout',
    opening.x !== 'centre' && `wf-callout--${opening.x}`,
    opening.below && 'wf-callout--below',
  ];
  return (
    <span ref={box} className={sides.filter(Boolean).join(' ')}>
      <span className="wf-callout-name">{props.name}</span>
      {props.lines.map((line) => (
        <span key={line}>{line}</span>
      ))}
    </span>
  );
}

function PlannedStop(props: {
  marker: StopMarker & { stop: NonNullable<StopMarker['stop']> };
  route: MapRoute;
  timeZone: string;
  focus: StopFocus | null;
  /** The preview stands here, and its card stands beside this. */
  visited: Ref<HTMLSpanElement> | null;
  onStop: ((index: number) => void) | undefined;
}) {
  const { marker, route, focus, visited, onStop } = props;
  const { number, stop } = marker;
  const index = number - 1;
  const category = kindLabel(stop.category);
  const time = formatArrivalTime(
    stop.arrivalIso,
    route.departIso ?? stop.arrivalIso,
    props.timeZone,
  );
  const pinned = focus?.pinned?.index === index ? focus.pinned : null;
  const focused = visited !== null || pinned !== null || focus?.hovered === index;
  /** Another stop has the attention: this one steps back. */
  const dimmed = !focused && (focus?.pinned != null || focus?.hovered != null);
  return (
    <AdvancedMarker
      position={marker.position}
      title={stopTitle(number, stop.name, stop.category ? category : null, time)}
      zIndex={focused ? Z.focusedStop : Z.stop}
      anchorPoint={CENTRE}
      {...(onStop && { onClick: () => onStop(index) })}
    >
      <span ref={visited} className="wf-stop-hit">
        <span
          className={`wf-stop-pin${focused ? ' wf-stop-pin--focused' : ''}${dimmed ? ' wf-pin--dimmed' : ''}`}
        >
          <Icon name={categoryIcon(stop.category)} size={16} />
          <span className="wf-stop-order">{number}</span>
        </span>
        {pinned && (
          <Callout
            pinned={pinned}
            name={stop.name}
            lines={[
              ...(stop.category ? [category] : []),
              stopOfCount(number, route.stops?.length ?? 0),
              arriveAt(time),
            ]}
          />
        )}
      </span>
    </AdvancedMarker>
  );
}

function Marker(props: {
  marker: MapMarker;
  side?: PillSide;
  pill?: Ref<HTMLSpanElement>;
  /** While planning: the words beside the start, and where they have room. */
  live?: { label: string; room: WordRoom['start'] } | undefined;
  /** During the preview the destination is a round mark: its name is on its card. */
  preview?: { mark: Ref<HTMLSpanElement> | null } | undefined;
}) {
  const { marker, live, preview } = props;
  return (
    <AdvancedMarker
      position={marker.position}
      title={marker.title}
      zIndex={marker.kind === 'stop' ? Z.stop : Z.marker}
      {...(marker.kind === 'destination' && {
        anchorPoint: preview ? CENTRE : PILL_ANCHOR[props.side ?? 'centre'],
      })}
      // Always given: the library does not take an earlier one back.
      {...(marker.kind === 'origin' && { anchorPoint: live ? CENTRE : FOOT })}
    >
      {marker.kind === 'origin' &&
        (live ? (
          <span className="wf-spot wf-spot--start">
            <Rings />
            <span className="wf-spot-dot" />
            <span
              className={`wf-spot-label wf-spot-label--${live.room?.side ?? 'right'}`}
              style={{ maxWidth: live.room?.width }}
            >
              {live.label}
            </span>
          </span>
        ) : (
          <span ref={props.pill} className="wf-start-pill wf-start-ring" {...ringOnce}>
            <span className="wf-start-dot" />
            Start
          </span>
        ))}
      {marker.kind === 'stop' && <span className="wf-pin wf-pin--stop">{marker.number}</span>}
      {marker.kind === 'destination' && preview && (
        <span ref={preview.mark} className="wf-end-mark">
          <Icon name="flag" size={20} />
        </span>
      )}
      {marker.kind === 'destination' && !preview && (
        <span ref={props.pill} className="wf-pin wf-pin--destination">
          <Icon name="flag" size={16} />
          {marker.name && <span className="wf-pin-name">{marker.name}</span>}
        </span>
      )}
    </AdvancedMarker>
  );
}

/**
 * The places to choose from. Where two nearly overlap, the lower number is on top. While it is still
 * open which one is meant they have a ring and a name. The question gives the same pins their numbers.
 */
function ResultPins({ model, names }: { model: PlanningMapModel; names: WordRoom['names'] }) {
  const { live, results = [], activeResult, onResult } = model;
  const found = live && live.places.length > 1 ? live.places : [];
  const listed = live
    ? found.map((place, i) => ({ ...place, number: i + 1, width: names[i] ?? null }))
    : results.map((result) => ({ ...result, width: null }));
  const before = new Map<string, number>();
  const pins = useLingering(
    listed.map((pin) => {
      const place = placeKey(pin.position);
      const same = before.get(place) ?? 0; // two results can be at one place
      before.set(place, same + 1);
      return { ...pin, key: `${place} ${same}` };
    }),
    MOTION_MS.leave,
  );
  const top = Z.marker + Math.max(0, ...pins.map(({ number }) => number)) + 1;
  // A row without a location has no pin to stand out, so the others stay as they are.
  const someActive = results.some(({ number }) => number === activeResult);
  return pins.map(({ key, number, name, position, width, leaving }) => {
    const active = !live && number === activeResult;
    const classes = [
      'wf-result-pin',
      live && 'wf-result-pin--found',
      active && 'wf-result-pin--active',
      someActive && !active && 'wf-pin--dimmed',
      leaving && 'wf-leaving',
    ];
    return (
      <AdvancedMarker
        key={`result-${key}`}
        position={position}
        title={live || leaving ? name : resultTitle(number, name)}
        zIndex={active ? top : top - number}
        {...(!live && !leaving && { onClick: () => onResult?.(number) })}
      >
        <span className={classes.filter(Boolean).join(' ')}>
          {live && <Rings />}
          <span className="wf-result-drop">
            {live || leaving ? (
              <span className="wf-result-pin-dot" />
            ) : (
              <span className="wf-result-pin-number">{number}</span>
            )}
          </span>
          {live && width !== null && (
            <span className="wf-found-name" style={{ maxWidth: width }}>
              {name}
            </span>
          )}
        </span>
      </AdvancedMarker>
    );
  });
}

/** A plan's route. That of a new answer draws itself when it is the chosen one, or else fades in. */
function RouteLine(props: {
  path: LatLngPoint[];
  selected: boolean;
  entering: boolean;
  /** Wider while the camera follows it. */
  flown: boolean;
  onClick: (() => void) | undefined;
}) {
  const { path, selected, entering, flown, onClick } = props;
  const share = useGrowth(MOTION_MS.route, entering);
  const chosen = flown ? PREVIEW_STYLE.route : ROUTE_STYLE.selected;
  const style = selected ? chosen : ROUTE_STYLE.other;
  const track = useMemo(() => trackOf(path), [path]);
  const drawn = selected && share < 1 ? splitAt(track, track.length * share).driven : path;
  return (
    <>
      {selected && <Polyline path={drawn} {...(flown ? PREVIEW_STYLE.edge : EDGE_STYLE)} />}
      <Polyline
        path={drawn}
        {...style}
        strokeOpacity={selected ? style.strokeOpacity : style.strokeOpacity * share}
        // The selected line too: on a road that plans share, it must take the click, or the line
        // below it would switch plans. An extra for mouse and touch only.
        {...(onClick && { onClick })}
      />
    </>
  );
}

const sizeOf = (box: HTMLElement | null | undefined, unknown: Size): Size =>
  box?.offsetWidth ? { width: box.offsetWidth, height: box.offsetHeight } : unknown;

/** Calls back once when a fit has ended, and never after the user has started to drag the map. */
function afterFit(map: google.maps.Map, done: () => void): () => void {
  const { event } = google.maps;
  // The API may still be loading its parts: without events, everything keeps its first place.
  if (!event) return () => undefined;
  const stop = () => {
    window.clearTimeout(timer);
    for (const listener of listeners) event.removeListener(listener);
  };
  const finish = () => {
    stop();
    done();
  };
  const timer = window.setTimeout(finish, IDLE_TIMEOUT_MS);
  const listeners = [
    event.addListenerOnce(map, 'idle', finish),
    event.addListenerOnce(map, 'dragstart', stop),
  ];
  return stop;
}

/** What was moved for the fit, for the plans it was worked out for. */
interface Settled {
  plans: string;
  /** Null: this bubble is not drawn. That is decided with the fit, and moving the map changes nothing. */
  places: ReturnType<typeof placeBubbles>;
  sides: PillSide[];
}

export function PlanningOverlay({ model }: { model: PlanningMapModel }) {
  const map = useMap();
  const { routes, selected, onSelect, live, entering = false } = model;
  // The plans of one answer: selecting another of them changes neither paths nor bubbles.
  const plans = routes.map((route) => route.key).join(' ');
  const paths = useMemo(() => routes.map(decodeRoute), [plans]);
  const firstPlaces = useMemo(() => placeBubbles(paths), [paths]);
  const [settled, setSettled] = useState<Settled | null>(null);
  const places = settled?.plans === plans ? settled.places : firstPlaces;
  const sides = settled?.plans === plans ? settled.sides : [];
  const bubbleBoxes = useRef<(HTMLElement | null)[]>([]);
  const pill = useRef<HTMLSpanElement>(null);
  const startPill = useRef<HTMLSpanElement>(null);
  const chosen = routes[selected];
  const many = routes.length > 1;
  const legs = useMemo(() => (chosen ? legSegments(chosen) : []), [chosen?.key]);
  const leg = legs[model.leg ?? -1] ?? [];
  // One marker from the choice of the start to its plans: it is new, with its ring, only when the
  // start itself is. Another plan, or a focused stop, does not make it again.
  const start: MapMarker | null | undefined = chosen
    ? markersOf(chosen).find(({ kind }) => kind === 'origin')
    : model.origin && { kind: 'origin', position: model.origin, title: 'Start' };

  const { version, insets, startSpots } = useMapInsets();

  /** The start that was placed last. */
  const placed = useRef('');
  /**
   * Moves the map only when the start would not be in the free part of it: then to the middle. On
   * Start the free part of a new start is the largest one around the card, and the right one of two
   * equal sides. After that it stays wherever it is seen, also when the card gets another height.
   */
  function showStart(shown: google.maps.Map, at: google.maps.LatLngLiteral): void {
    const { clientWidth: width, clientHeight: height } = shown.getDiv();
    const all = visibleMapRect({ width, height }, insets('planning'));
    const spots = startSpots() ?? [all];
    const free = spots[0] ?? all;
    const known = placed.current === `${at.lat},${at.lng}`;
    placed.current = `${at.lat},${at.lng}`;
    const projection = shown.getProjection();
    const zoom = shown.getZoom();
    const centre = shown.getCenter();
    const middle = centre && projection?.fromLatLngToPoint(centre);
    const point = projection?.fromLatLngToPoint(at);
    if (!projection || !middle || !point || zoom === undefined) return shown.panTo(at);
    const scale = 2 ** zoom;
    const pixel = {
      x: (point.x - middle.x) * scale + width / 2,
      y: (point.y - middle.y) * scale + height / 2,
    };
    if ((known ? spots : [free]).some((spot) => inRect(pixel, spot))) return;
    const off = {
      x: (free.left + free.right - width) / 2,
      y: (free.top + free.bottom - height) / 2,
    };
    if (off.x === 0 && off.y === 0) return shown.panTo(at);
    const to = projection.fromPointToLatLng(
      new google.maps.Point(point.x - off.x / scale, point.y - off.y / scale),
    );
    if (to) shown.panTo(to);
  }

  /** In pixels at the zoom of the fit: which bubbles cover others, and which pills cross an edge. */
  function settle(shown: google.maps.Map, around: Insets): void {
    const projection = shown.getProjection();
    const zoom = shown.getZoom();
    const centre = shown.getCenter();
    const middle = centre && projection?.fromLatLngToPoint(centre);
    if (!projection || zoom === undefined || !middle) return;
    const { clientWidth, clientHeight } = shown.getDiv();
    const free = visibleMapRect({ width: clientWidth, height: clientHeight }, around);
    const scale = 2 ** zoom;
    const toPixel = (at: google.maps.LatLngLiteral) => {
      const point = projection.fromLatLngToPoint(at) ?? middle;
      return {
        x: (point.x - middle.x) * scale + clientWidth / 2,
        y: (point.y - middle.y) * scale + clientHeight / 2,
      };
    };
    const bubbles = paths.map((path, i) => {
      const box = bubbleBoxes.current[i];
      return { at: firstPlaces[i] ?? null, path, size: sizeOf(box, BUBBLE_SIZE) };
    });
    const pillSize = sizeOf(pill.current, PILL_SIZE);
    const turned = routes.map(({ waypoints, destinationName }) => {
      const end = waypoints.find(({ kind }) => kind === 'destination');
      // Only the selected plan's pill is on screen to be measured.
      const known = destinationName === chosen?.destinationName ? pillSize : PILL_SIZE;
      return end ? pillSide(toPixel(end).x, known.width, free) : 'centre';
    });
    /** The pills at the two ends stand on their places. The bubbles keep clear of them. */
    const ends = (chosen?.waypoints ?? []).flatMap((waypoint) => {
      if (waypoint.kind === 'stop') return [];
      const isEnd = waypoint.kind === 'destination';
      const size = isEnd ? pillSize : sizeOf(startPill.current, PILL_SIZE);
      const side = isEnd ? (turned[selected] ?? 'centre') : 'centre';
      const { x, y } = toPixel(waypoint);
      return [{ x: x + PILL_SHIFT[side] * size.width, y: y - size.height / 2, ...size }];
    });
    const stops = routes.map(({ waypoints }) =>
      waypoints.flatMap((waypoint) => {
        if (waypoint.kind !== 'stop') return [];
        const { x, y } = toPixel(waypoint);
        return [{ x: x + STOP_SHIFT.x, y: y + STOP_SHIFT.y, ...STOP_SIZE }];
      }),
    );
    setSettled({
      plans,
      places: many ? separateBubbles(bubbles, toPixel, ends, free, stops) : firstPlaces,
      sides: turned,
    });
  }

  // Fit to every route drawn, once for each answer: selecting another plan moves nothing. With no
  // route, to the start and the results. Again when what floats over the map has changed, unless the
  // user has moved the map meanwhile.
  const flight = useFlyover(map, model, chosen, paths[selected] ?? [], version);
  /** The mark of the place where the camera stands. */
  const mark = useRef<HTMLSpanElement>(null);
  // The button is new after a preview, and what had the focus is gone.
  const previewButton = useRef<HTMLButtonElement>(null);
  const flew = useRef(false);
  useEffect(() => {
    if (flew.current && !flight.flying) previewButton.current?.focus({ preventScroll: true });
    flew.current = flight.flying;
  }, [flight.flying]);
  const moves = useUserMoved(map, flight.flying);
  const camera = usePlanningCamera(map, live, model.origin, moves);
  const fitted = useRef({ what: '', version });
  /** The bubbles are placed for the view of the fit, so never during a preview, but after it. */
  const settling = useRef<{ flying: boolean; waits: Insets | null }>({
    flying: false,
    waits: null,
  });
  settling.current.flying = flight.flying;
  const shownResults = (model.results ?? [])
    .map(({ number, position }) => `${number}:${position.lat},${position.lng}`)
    .join(' ');
  useEffect(() => {
    if (!map || live) return;
    const what = `${plans}|${model.origin?.lat},${model.origin?.lng}|${shownResults}`;
    const again = fitted.current.what === what && fitted.current.version !== version;
    fitted.current = { what, version };
    if (again && moves.byUser()) return;
    if (!chosen && shownResults) {
      const places = (model.results ?? []).map(({ position }) => position);
      if (camera.stays([...(model.origin ? [model.origin] : []), ...places])) return;
    }
    if (!chosen && model.origin && !shownResults) {
      moves.fitted();
      showStart(map, model.origin);
      return;
    }
    const points = withMinimumSpan(framePoints(model));
    if (points.length === 0) return;
    const bounds = new google.maps.LatLngBounds();
    for (const point of points) bounds.extend(point);
    const around = insets('shown');
    moves.fitted();
    map.fitBounds(bounds, around);
    settling.current.waits = null;
    if (!chosen) return;
    return afterFit(map, () => {
      if (settling.current.flying) settling.current.waits = around;
      else settle(map, around);
    });
  }, [map, live === undefined, plans, version, model.origin?.lat, model.origin?.lng, shownResults]);
  useEffect(() => {
    const { waits } = settling.current;
    if (!map || flight.flying || !waits) return;
    settling.current.waits = null;
    settle(map, waits);
  }, [flight.flying]);

  const { shown } = camera;
  const words =
    live && shown
      ? wordRoom(
          model.origin
            ? { at: pixelOf(model.origin, shown.view, shown.size), label: live.startLabel }
            : null,
          live.places.map(({ name, position }) => ({
            at: pixelOf(position, shown.view, shown.size),
            name,
          })),
          shown.free,
        )
      : null;

  return (
    <>
      {routes.map(
        (route, i) =>
          (i === selected || !flight.flying) && (
            <RouteLine
              key={`line-${route.key}`}
              path={paths[i] ?? []}
              selected={i === selected}
              entering={entering}
              flown={flight.flying}
              onClick={many && onSelect ? () => onSelect(i) : undefined}
            />
          ),
      )}
      <PlanningLive
        live={live}
        origin={model.origin}
        pillWidth={words?.pill ?? null}
        zIndex={LIVE_Z}
      />
      {leg.length > 1 && !flight.flying && <Polyline key="leg" path={leg} {...LEG_STYLE} />}
      {chosen &&
        !entering &&
        roadGaps(chosen).map((gap) => (
          <Polyline
            key={`gap-${chosen.key}-${gap[0].lat},${gap[0].lng}`}
            path={gap}
            {...GAP_STYLE}
          />
        ))}
      {many &&
        !flight.flying &&
        routes.map((route, i) => {
          const at = places[i];
          if (!at) return null;
          const time = formatArrivalTime(
            route.arrivalIso,
            route.departIso ?? route.arrivalIso,
            model.timeZone,
          );
          const minutes = route.tripTime ?? '';
          const isSelected = i === selected;
          // onClick and title sit on the marker itself, with plain content. Without onClick the
          // library turns pointer events off for the content; with it, Google makes the marker a
          // focusable button named by its title. The selected one keeps its onClick, or it would
          // leave the keyboard's group of markers while it has the focus.
          return (
            <AdvancedMarker
              key={`time-${route.key}`}
              position={at}
              zIndex={isSelected ? Z.selectedBubble : Z.bubble}
              anchorPoint={CENTRE}
              title={bubbleTitle(route.label ?? '', minutes, time, isSelected)}
              onClick={() => onSelect?.(i)}
            >
              <span className={entering ? 'wf-bubble-hit wf-fading-in' : 'wf-bubble-hit'}>
                <span
                  ref={(box) => {
                    bubbleBoxes.current[i] = box;
                  }}
                  className={isSelected ? 'wf-bubble wf-bubble--selected' : 'wf-bubble'}
                >
                  {minutes}
                </span>
              </span>
            </AdvancedMarker>
          );
        })}
      {start && (
        <Marker
          key={`start-${start.position.lat},${start.position.lng}`}
          marker={start}
          pill={startPill}
          live={live && { label: live.startLabel, room: words?.start ?? null }}
        />
      )}
      {chosen &&
        markersOf(chosen).map((marker, i) => {
          if (marker.kind === 'origin') return null;
          const key = `${chosen.key}-${i}`;
          return marker.kind === 'stop' && marker.stop ? (
            <PlannedStop
              key={key}
              marker={{ ...marker, stop: marker.stop }}
              route={chosen}
              timeZone={model.timeZone}
              focus={model.focus ?? null}
              visited={flight.place === i - 1 ? mark : null}
              onStop={model.onStop}
            />
          ) : (
            <Marker
              key={key}
              marker={marker}
              side={sides[selected]}
              pill={pill}
              preview={
                flight.flying
                  ? { mark: flight.place === (legs.length > 0 ? i - 1 : 0) ? mark : null }
                  : undefined
              }
            />
          );
        })}
      <ResultPins model={model} names={words?.names ?? []} />
      {chosen && flight.flying && (
        // After the markers: a card looks for its own when it comes.
        <PreviewStage
          route={chosen}
          timeZone={model.timeZone}
          withStops={legs.length > 0}
          place={flight.place}
          reached={flight.reached}
          line={flight.line}
          marker={mark}
          onEnd={() => model.onFly?.(false)}
        />
      )}
      {flight.possible && !flight.flying && (
        <button
          ref={previewButton}
          type="button"
          className="wf-map-button wf-preview"
          onClick={() => model.onFly?.(true)}
        >
          <span className="wf-preview-mark">
            <Icon name="play" size={16} />
          </span>
          {PREVIEW_ROUTE}
        </button>
      )}
    </>
  );
}
