// The colour tokens for TypeScript consumers, such as the map's polylines and markers. tokens.css
// stays the source; a test keeps the two in step.
export const COLOR = {
  canvas: '#faf8f5',
  surface: '#ffffff',
  track: '#ece6dd',
  line: '#e7e1d8',
  hairline: '#f0ebe3',
  ink: '#1d2125',
  'ink-2': '#5b626b',
  placeholder: '#6b727a',
  accent: '#0f766e',
  'accent-soft': '#e3f0ee',
  'accent-strong': '#0b544e',
  'route-edge': '#b9d8d3',
  warning: '#9a5b07',
  'warning-bg': '#fbefdb',
  danger: '#a32d2d',
  open: '#17613c',
  'open-bg': '#dcefe2',
  soon: '#8a4f05',
  'soon-bg': '#fbe9cf',
  closed: '#9b2424',
  'closed-bg': '#fbe3e1',
  'unknown-bg': '#e9e9e7',
  origin: '#378add',
  'accent-faint': '#f1f8f6',
  'segment-ink': '#3f464e',
  'soft-track': '#f4f0ea',
  'scroll-thumb': '#cfc9bf',
} as const;

export type ColorToken = keyof typeof COLOR;

/** The planning map's routes: the selected one on top in the accent, the others muted. */
export const ROUTE_STYLE = {
  selected: { strokeColor: COLOR.accent, strokeWeight: 6, strokeOpacity: 1, zIndex: 3 },
  other: { strokeColor: COLOR.placeholder, strokeWeight: 4, strokeOpacity: 0.7, zIndex: 1 },
} as const;

/** The soft light edge of the selected route: under it, and over the others. */
export const EDGE_STYLE = {
  strokeColor: COLOR['route-edge'],
  strokeWeight: 16,
  strokeOpacity: 0.75,
  zIndex: 2,
  clickable: false,
} as const;

/** Both in the preview, where nothing else is on the map. */
export const PREVIEW_STYLE = {
  route: { ...ROUTE_STYLE.selected, strokeWeight: 11 },
  edge: { ...EDGE_STYLE, strokeWeight: 24 },
} as const;

/** The road straight to the destination, while the trip is still planned: thin and grey. */
export const ROAD_STYLE = {
  strokeColor: COLOR.placeholder,
  strokeWeight: 3,
  strokeOpacity: 0.75,
  zIndex: 0,
  clickable: false,
} as const;

/**
 * How long the parts of the map take that no style can move, in milliseconds. Nothing waits for
 * them. `leave` is also --wf-duration-leave.
 */
export const MOTION_MS = {
  /** Towards the start, while there is nothing else to show. */
  toStart: 2600,
  toPlaces: 600,
  road: 350,
  route: 700,
  leave: 200,
} as const;

/** One drive of the selected route, over it. Clicks go through to the routes. */
export const LEG_STYLE = {
  strokeColor: COLOR['accent-strong'],
  strokeWeight: 8,
  strokeOpacity: 1,
  zIndex: 4,
  clickable: false,
} as const;

/** Between a place and the road: 3 px grey dots every 8 px, in place of a stroke. */
export const GAP_STYLE = {
  strokeOpacity: 0,
  zIndex: 0,
  clickable: false,
  icons: [
    {
      icon: {
        path: 'M -1 0 a 1 1 0 1 0 2 0 a 1 1 0 1 0 -2 0',
        fillColor: COLOR['ink-2'],
        fillOpacity: 1,
        strokeOpacity: 0,
        scale: 1.5,
      },
      offset: '0',
      repeat: '8px',
    },
  ],
};
