// How much of the map is covered, and what is left of it. Everything that frames the planning map,
// or places something on it, uses these numbers and never the whole box of the map. Pure: what is on
// the page is measured by useMapFrame.ts.
import type { Band } from '../ui/breakpoints';

/** In CSS pixels, from each side of the map. Google takes them as the padding of a fit. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}
/**
 * What the map is for: a route or places to choose from, what is known while planning, or the car of a
 * trip.
 */
export type MapScene = 'shown' | 'planning' | 'car';
export interface Size {
  width: number;
  height: number;
}

/** From the top left corner of the map. */
export interface Measured {
  /** The right edge of the panel that floats over the map. */
  panelRight: number;
  /** The bottom edge of the bar with the request over the map. 0 without one. */
  topBarBottom: number;
}

const all = (side: number): Insets => ({ top: side, right: side, bottom: side, left: side });

/** Where nothing floats over the map: around what is fitted, and around an open callout. */
export const PLAIN_INSETS = all(48);
export const PLAIN_CALLOUT_INSETS = all(8);
/** An open callout may come this much closer: half of a stop, which can be at the edge itself. */
const CALLOUT_SLACK = 16;
export const calloutRoom = ({ top, right, bottom, left }: Insets): Insets => ({
  top: top - CALLOUT_SLACK,
  right: right - CALLOUT_SLACK,
  bottom: bottom - CALLOUT_SLACK,
  left: left - CALLOUT_SLACK,
});
/** What has to be left in each direction. */
export const MIN_FREE_PX = 120;
/**
 * Around the places while planning: their names, the label of the start and the rings need more room
 * than a route. On top there is also the line of words under the bar.
 */
const AROUND_PLACES = {
  desktop: { belowBar: 104, side: 96, bottom: 96 },
  tablet: { belowBar: 100, side: 72, bottom: 88 },
} as const;
/** The same on a phone, where nothing covers the map. */
export const PHONE_PLACES: Insets = { top: 64, right: 72, bottom: 66, left: 72 };

/** Beside the panel of a trip, at the bottom above Google's logo and terms. */
const FLOATING = {
  desktop: { top: 96, right: 48, bottom: 72, besidePanel: 48 },
  tablet: { top: 88, right: 40, bottom: 64, besidePanel: 40 },
} as const;
/**
 * Around the plans, where the bar is. On top a pill stands above its place, below the bar. At the bottom there is
 * "Preview route", above what is Google's.
 */
const AROUND_PLANS = {
  desktop: { belowBar: 40, side: 48, bottom: 104 },
  tablet: { belowBar: 36, side: 40, bottom: 96 },
} as const;

export function insetsFor(
  band: Exclude<Band, 'phone'>,
  scene: MapScene,
  { panelRight, topBarBottom }: Measured,
): Insets {
  if (scene === 'planning') {
    const { belowBar, side, bottom } = AROUND_PLACES[band];
    return { top: topBarBottom + belowBar, right: side, bottom, left: panelRight + side };
  }
  if (topBarBottom === 0) {
    const { besidePanel, ...sides } = FLOATING[band];
    return { ...sides, left: panelRight + besidePanel };
  }
  const { belowBar, side, bottom } = AROUND_PLANS[band];
  return { top: topBarBottom + belowBar, right: side, bottom, left: panelRight + side };
}

/** What stands over the map on Start, from its top left corner. */
export interface Composer extends Rect {
  /** The top edge of the line of facts, near the bottom of the map. Without it nothing is there. */
  factsTop?: number | undefined;
}
/** On top it clears the links, at the bottom Google's logo, terms and buttons. */
const AROUND_COMPOSER = {
  desktop: { top: 88, side: 48, bottom: 96 },
  tablet: { top: 84, side: 40, bottom: 88 },
} as const;
const BELOW_COMPOSER = 32;

/**
 * For a route on Start. From 1024 px the card is at the left then, and the route is right of it. On a
 * tablet it is right of the card or below it, whichever is larger.
 */
export function startInsets(
  band: Exclude<Band, 'phone'>,
  composer: Composer,
  { width, height }: Size,
): Insets {
  const { top, side, bottom } = AROUND_COMPOSER[band];
  const free = [
    { top, right: side, bottom, left: composer.right + side },
    { top: composer.bottom + BELOW_COMPOSER, right: side, bottom, left: side },
  ]
    .map((insets) => ({
      insets,
      across: width - insets.left - insets.right,
      down: height - insets.top - insets.bottom,
    }))
    .filter(({ across, down }) => Math.min(across, down) >= MIN_FREE_PX)
    // Already in this order: what is right of the card comes first.
    .sort((a, b) => (band === 'desktop' ? 0 : b.across * b.down - a.across * a.down));
  return free[0]?.insets ?? PLAIN_INSETS;
}

/** Around the point of the start marker, so that all of the marker is seen. */
const MARKER = { side: 46, above: 26, below: 26 };
/** The links on top, and at the bottom what is Google's. Its buttons are higher, at the right. */
const [LINKS, TERMS, BUTTONS] = [72, 40, 70];

/**
 * Where the start marker is seen on Start: beside, below or above the title with its card and the
 * examples, and always above the facts. A marker needs much less room than a route. The largest place
 * is first, and the right one of two equal sides. There is none when the card fills the map.
 */
export function startSpots(card: Composer, { width, height }: Size): Rect[] {
  const { side, above, below } = MARKER;
  const end = Math.min(height - TERMS, card.factsTop ?? height);
  const [top, bottom] = [LINKS + above, end - below];
  const right = { left: card.right + side, right: width - side, top, bottom };
  // Google's buttons take a corner of it, which does not make it the smaller side.
  const clear = Math.min(bottom, height - TERMS - BUTTONS - below);
  return [
    right,
    { left: side, right: card.left - side, top, bottom },
    { left: side, right: width - side - BUTTONS, top: card.bottom + above, bottom },
    { left: side, right: width - side, top, bottom: card.top - below },
  ]
    .sort((a, b) => area(b) - area(a))
    .map((spot) => (spot === right ? { ...spot, bottom: clear } : spot))
    .filter((spot) => spot.right >= spot.left && spot.bottom >= spot.top);
}
/**
 * A place may be a line, so every side counts as a little longer. Whole pixels: a card in the middle
 * of the window has the same room on both sides, whatever the fractions are.
 */
const area = ({ left, right, top, bottom }: Rect) =>
  Math.max(0, Math.round(right - left) + 1) * Math.max(0, Math.round(bottom - top) + 1);

/** What is on the screen during a trip, from the top left corner of the map. */
export interface TripPlaces {
  /**
   * Between the card with its messages and the bar, and left of the window "Add a stop". Null while
   * the calm card is in the middle.
   */
  free: Rect | null;
  calm: Rect | null;
}
/** A pill with a name reaches up to 90 px to each side of its place, and stands above it. */
const AROUND_TRIP = {
  desktop: { above: 64, side: 96, below: 40 },
  tablet: { above: 56, side: 88, below: 32 },
  phone: { above: 56, side: 72, below: 48 },
} as const;
/** The car and the pin of a stop are never cut off by the card or the bar. */
const LEAST_AROUND = 28;

/** For the whole route during a trip. In a small place its margins give way, but never the card. */
export function tripInsets(band: Band, { free, calm }: TripPlaces, size: Size): Insets {
  const { above, side, below } = AROUND_TRIP[band];
  if (calm) {
    const around = startInsets(band === 'phone' ? 'tablet' : band, calm, size);
    const spare = size.width - around.left - around.right - MIN_FREE_PX;
    const more = Math.min(side, Math.max(0, spare)) / 2; // for the name of the destination
    return { ...around, left: around.left + more, right: around.right + more };
  }
  if (!free) return PLAIN_INSETS;
  const margin = (wanted: number, space: number, both: number) =>
    Math.max(LEAST_AROUND, wanted * Math.min(1, Math.max(0, (space - MIN_FREE_PX) / both)));
  const down = (wanted: number) => margin(wanted, free.bottom - free.top, above + below);
  const across = margin(side, free.right - free.left, 2 * side);
  return {
    top: free.top + down(above),
    right: size.width - free.right + across,
    bottom: size.height - free.bottom + down(below),
    left: free.left + across,
  };
}

/** The car never stands for less than this part of the height under the top of the map. */
const CARD_PART = 0.28;
/**
 * Where the car is, in the middle between the two sides. A card or a line that comes changes nothing
 * for the car, unless it needs the room.
 */
export function carInsets({ free }: TripPlaces, { height }: Size): Insets {
  if (!free) return PLAIN_INSETS;
  const calm = Math.min(Math.round(height * CARD_PART), free.bottom - MIN_FREE_PX);
  return { top: Math.max(free.top, calm), right: 0, bottom: height - free.bottom, left: 0 };
}

/** Google must never get a padding that leaves no map: the plain one, when too little is left. */
export function safeInsets(insets: Insets, { width, height }: Size): Insets {
  const free = Math.min(width - insets.left - insets.right, height - insets.top - insets.bottom);
  return free < MIN_FREE_PX ? PLAIN_INSETS : insets;
}

/** The part of the map that nothing covers, as edges from its top left corner. */
export type Rect = Insets;

export const visibleMapRect = ({ width, height }: Size, insets: Insets): Rect => ({
  left: insets.left,
  top: insets.top,
  right: width - insets.right,
  bottom: height - insets.bottom,
});

export const inRect = ({ x, y }: { x: number; y: number }, rect: Rect): boolean =>
  x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
