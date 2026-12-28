// Measures what floats over the planning map. AppShell provides it, and the map reads it.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { bandOf, type Band } from '../ui/breakpoints';
import {
  PHONE_PLACES,
  PLAIN_CALLOUT_INSETS,
  PLAIN_INSETS,
  calloutRoom,
  carInsets,
  insetsFor,
  safeInsets,
  startInsets,
  startSpots,
  tripInsets,
  type Composer,
  type Insets,
  type MapScene,
  type Rect,
  type TripPlaces,
} from './mapInsets';

/**
 * The panel beside the map, floating over it, or, on Start, the composer in the middle of the map, and
 * at its left with a route. From planning to the saved trip a card at the left, with a bar over the
 * map. On a phone the panel is below the map every time, but for a trip: a card at the top of the map
 * and a bar at the bottom, on every screen.
 */
export type ShellLayout = 'beside' | 'floating' | 'start' | 'planning' | 'trip';

export interface MapFrame {
  band: Band;
  /** Goes up a moment after something that was measured has changed. */
  version: number;
  /** Measured when it is called, so a fit never uses an old size. */
  insets: (scene: MapScene) => Insets;
  /** Where the start marker is seen beside the card on Start. Null: in all that is free. */
  startSpots: () => Rect[] | null;
  /** Around an open callout. */
  calloutInsets: () => Insets;
  /** For the bar with the request over the map. */
  topBar: (bar: HTMLElement | null) => void;
  /** For the title, the card and the examples on Start. The line of facts comes right after them. */
  composer: (box: HTMLElement | null) => void;
  /** For what is left of the map between the card and the bar of a trip. */
  tripFree: (box: HTMLElement | null) => void;
}

export const MapFrameContext = createContext<MapFrame>({
  band: 'desktop',
  version: 0,
  insets: () => PLAIN_INSETS,
  startSpots: () => null,
  calloutInsets: () => PLAIN_CALLOUT_INSETS,
  topBar: () => undefined,
  composer: () => undefined,
  tripFree: () => undefined,
});

export const useMapInsets = () => useContext(MapFrameContext);

const SETTLE_MS = 150;
/** A phone's address bar changes the height of the map while the page scrolls. That is no change. */
const ADDRESS_BAR_PX = 48;

interface Measures {
  layout: ShellLayout;
  band: Band;
  width: number;
  height: number;
  panelRight: number;
  topBarBottom: number;
  /** Null while Start is not on screen. */
  composer: Composer | null;
  trip: TripPlaces;
}

/** On Start only what is left of the map counts, not every line that the card grows. */
function startMoved(a: Measures, b: Measures): boolean {
  if (b.layout !== 'start' || b.band === 'phone' || !a.composer || !b.composer) return false;
  const [before, after] = [startInsets(b.band, a.composer, a), startInsets(b.band, b.composer, b)];
  // The start is moved only when it is covered, so telling the map too often does nothing.
  const spots = [a, b].map((m) => m.composer && JSON.stringify(startSpots(m.composer, m)));
  return before.left !== after.left || before.top !== after.top || spots[0] !== spots[1];
}

/** The floating panel and the card of the plans leave the same part of the map free, but for this. */
const PANEL_SLACK_PX = 8;
const placeOf = ({ layout }: Measures) => (layout === 'planning' ? 'floating' : layout);

/**
 * During a trip the place of the car counts, and the window beside it, not every line that the card
 * grows.
 */
function tripMoved(a: Measures, b: Measures): boolean {
  if (b.layout !== 'trip') return false;
  const [before, after] = [carInsets(a.trip, a), carInsets(b.trip, b)];
  return (
    a.trip.free?.right !== b.trip.free?.right ||
    (['top', 'bottom'] as const).some((side) => Math.abs(before[side] - after[side]) > 2)
  );
}

function differ(a: Measures, b: Measures): boolean {
  const slack = b.band === 'phone' && a.width === b.width ? ADDRESS_BAR_PX : 0;
  return (
    placeOf(a) !== placeOf(b) ||
    a.band !== b.band ||
    a.width !== b.width ||
    Math.abs(a.height - b.height) > slack ||
    Math.abs(a.panelRight - b.panelRight) > PANEL_SLACK_PX ||
    a.topBarBottom !== b.topBarBottom ||
    startMoved(a, b) ||
    tripMoved(a, b)
  );
}

/** Where its right edge is when it has not slid away (preview.css). */
function rightOf(element: Element): number {
  const { transform } = getComputedStyle(element);
  const slid = /^matrix\(/.test(transform) ? new DOMMatrixReadOnly(transform).m41 : 0;
  return element.getBoundingClientRect().right - slid;
}

export function useMapFrame(
  layout: ShellLayout,
  panel: RefObject<HTMLElement | null>,
  map: RefObject<HTMLElement | null>,
): MapFrame {
  const [version, setVersion] = useState(0);
  const [band, setBand] = useState<Band>(() => bandOf(window.innerWidth));
  const bar = useRef<HTMLElement | null>(null);
  const box = useRef<HTMLElement | null>(null);
  const free = useRef<HTMLElement | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const now = useRef(layout);
  now.current = layout;
  /** As it was when the map was last told. */
  const told = useRef<Measures | null>(null);

  const measure = useCallback((): Measures => {
    const frame = map.current?.getBoundingClientRect();
    const [left, top] = [frame?.left ?? 0, frame?.top ?? 0];
    /** What covers the left of the map: all of the panel, or the card in it. */
    const cover =
      now.current === 'floating'
        ? panel.current
        : now.current === 'planning'
          ? panel.current?.querySelector('.wf-planning-card')
          : null;
    const card = now.current === 'start' ? box.current?.getBoundingClientRect() : undefined;
    const over = bar.current?.getBoundingClientRect();
    const band = bandOf(window.innerWidth);
    /**
     * Hidden under History, and gone from Review on, it still counts: the map does not move there and
     * back, and the links stand in the same line.
     */
    const barBottom = () => {
      if (band === 'phone' || now.current === 'start') return 0; // on a phone it is below the map
      return over && over.height > 0 ? over.bottom - top : (told.current?.topBarBottom ?? 0);
    };
    const placeOnMap = (element: Element | null | undefined): Rect | null => {
      const place = element?.getBoundingClientRect();
      if (!place || place.width === 0) return null;
      const [x, y] = [place.left - left, place.top - top];
      return { left: x, top: y, right: x + place.width, bottom: y + place.height };
    };
    const facts = box.current?.nextElementSibling?.getBoundingClientRect();
    return {
      layout: now.current,
      band,
      width: frame?.width ?? 0,
      height: frame?.height ?? 0,
      panelRight: cover ? rightOf(cover) - left : 0,
      topBarBottom: barBottom(),
      composer: card
        ? {
            left: card.left - left,
            top: card.top - top,
            right: card.right - left,
            bottom: card.bottom - top,
            // Without a height it is left out, in a low window.
            factsTop: facts?.height ? facts.top - top : undefined,
          }
        : null,
      trip: {
        free: placeOnMap(free.current),
        calm:
          now.current === 'trip' ? placeOnMap(panel.current?.querySelector('.wf-trip-calm')) : null,
      },
    };
  }, []);

  /** Tells the map when the measures stay changed for a moment. */
  const changed = useRef<() => void>(() => undefined);
  useEffect(() => {
    let timer: number | undefined;
    told.current = measure();
    changed.current = () => {
      window.clearTimeout(timer);
      const measured = measure();
      setBand(measured.band);
      if (measured.width === 0 || measured.height === 0) return;
      if (told.current && !differ(told.current, measured)) return;
      timer = window.setTimeout(() => {
        told.current = measure();
        setVersion((n) => n + 1);
      }, SETTLE_MS);
    };
    const run = () => changed.current();
    window.addEventListener('resize', run);
    if (typeof ResizeObserver !== 'undefined') {
      observer.current = new ResizeObserver(run);
      const card = free.current?.previousElementSibling;
      const parts = [panel.current, map.current, bar.current, box.current, free.current, card];
      for (const element of parts) {
        if (element) observer.current.observe(element);
      }
    }
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('resize', run);
      observer.current?.disconnect();
      observer.current = null;
    };
  }, []);
  // The panel came or went. Also when the map has kept its size: Google hears of a new one later.
  useEffect(() => changed.current(), [layout]);

  const topBar = useCallback((element: HTMLElement | null) => {
    if (bar.current) observer.current?.unobserve(bar.current);
    bar.current = element;
    if (element) observer.current?.observe(element);
  }, []);

  const composer = useCallback((element: HTMLElement | null) => {
    if (box.current) observer.current?.unobserve(box.current);
    box.current = element;
    if (element) observer.current?.observe(element);
  }, []);

  const tripFree = useCallback((element: HTMLElement | null) => {
    if (free.current) observer.current?.unobserve(free.current);
    free.current = element;
    if (element) observer.current?.observe(element);
    // Its place can change and not its size: then the card above it has another height.
    if (element?.previousElementSibling) observer.current?.observe(element.previousElementSibling);
  }, []);

  return useMemo<MapFrame>(() => {
    const insets = (scene: MapScene): Insets => {
      const measured = measure();
      if (measured.layout === 'trip') {
        return scene === 'car'
          ? carInsets(measured.trip, measured)
          : tripInsets(measured.band, measured.trip, measured);
      }
      if (measured.layout === 'beside') return PLAIN_INSETS;
      if (measured.band === 'phone') {
        return measured.layout === 'planning' && scene === 'planning' ? PHONE_PLACES : PLAIN_INSETS;
      }
      if (measured.layout === 'start') {
        return measured.composer
          ? startInsets(measured.band, measured.composer, measured)
          : PLAIN_INSETS;
      }
      return safeInsets(insetsFor(measured.band, scene, measured), measured);
    };
    const plain = () => now.current === 'beside' || bandOf(window.innerWidth) === 'phone';
    return {
      band,
      version,
      insets,
      startSpots: () => {
        const { layout: at, band: width, composer: card, ...size } = measure();
        return at === 'start' && width !== 'phone' && card ? startSpots(card, size) : null;
      },
      calloutInsets: () => (plain() ? PLAIN_CALLOUT_INSETS : calloutRoom(insets('shown'))),
      topBar,
      composer,
      tripFree,
    };
  }, [band, version]);
}
