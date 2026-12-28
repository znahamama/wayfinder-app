// The widths at which the layout changes, for code. The style sheets have the same numbers, and a
// test keeps the two in step (test/ui/breakpoints.test.ts).
export const TABLET_FROM = 768;
export const DESKTOP_FROM = 1024;
export const WIDE_FROM = 1280;
/** Below this height the floating panel has the title and the arrival of a phone. */
export const TALL_FROM = 720;

/** Below this width too little of the map is free beside the composer in the middle: it goes left. */
export const COMPOSER_CENTRED_FROM = 1192;

/** The floating panel. */
export const PANEL_WIDTH = { tablet: 360, desktop: 400, wide: 440 } as const;

export type Band = 'phone' | 'tablet' | 'desktop';

export function bandOf(width: number): Band {
  if (width < TABLET_FROM) return 'phone';
  return width < DESKTOP_FROM ? 'tablet' : 'desktop';
}
