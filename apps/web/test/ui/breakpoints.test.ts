// The widths are in ui/breakpoints.ts and in the style sheets, which cannot read them from there.
import { expect, it } from 'vitest';
import {
  COMPOSER_CENTRED_FROM,
  DESKTOP_FROM,
  PANEL_WIDTH,
  TABLET_FROM,
  TALL_FROM,
  WIDE_FROM,
  bandOf,
} from '../../src/ui/breakpoints';
import { css, rule } from './helpers';

const base = css('styles/base.css');

it.each([
  [TABLET_FROM, PANEL_WIDTH.tablet],
  [DESKTOP_FROM, PANEL_WIDTH.desktop],
  [WIDE_FROM, PANEL_WIDTH.wide],
])('has the floating panel from %i px at %i px in the styles too', (from, width) => {
  const block = base.split('@media ').find((part) => part.startsWith(`(min-width: ${from}px)`));
  const inside = (block ?? '').slice((block ?? '').indexOf('{') + 1);
  expect(rule(inside, '.wf-shell--floating > .wf-shell-panel')).toMatch(
    new RegExp(`\\swidth: ${width}px;`),
  );
  expect(rule(inside, '.wf-shell--floating .wf-shell-map > .error-banner')).toContain(
    `padding-left: calc(${width}px +`,
  );
});

it('uses no other widths in the styles than these, and the narrowest phones', () => {
  const sheets = ['base', 'planning', 'tokens'].map((name) => css(`styles/${name}.css`)).join('\n');
  const widths = [...sheets.matchAll(/\((min|max)-width: (\d+)px\)/g)].map(
    ([, side, px]) => Number(px) + (side === 'max' ? 1 : 0),
  );
  expect([...new Set(widths)].sort((a, b) => a - b)).toEqual([
    381,
    TABLET_FROM,
    DESKTOP_FROM,
    COMPOSER_CENTRED_FROM,
    WIDE_FROM,
  ]);
  expect(sheets).toContain(`@media (max-height: ${TALL_FROM - 1}px)`);
});

it.each([
  [360, 'phone'],
  [767, 'phone'],
  [768, 'tablet'],
  [1023, 'tablet'],
  [1024, 'desktop'],
  [1456, 'desktop'],
])('calls %i px a %s', (width, band) => expect(bandOf(width)).toBe(band));
