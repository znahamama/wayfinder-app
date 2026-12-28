// @vitest-environment jsdom
// The layout of the final polish, with the real style sheets.
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { fuelCafePlan } from '../fixtures/increment2';
import { addStyles, mountApp, press, unmountApp } from '../navigationHelpers';
import { css, rule } from '../ui/helpers';
import { field, pickStart, plan, planningApi } from './planningHelpers';

vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: () => null,
  useMap: () => null,
  useMapsLibrary: () => null,
}));
afterEach(unmountApp);

const planning = css('styles/planning.css');
const base = css('styles/base.css');
const style = (element: Element | null | undefined) => {
  if (!element) throw new Error('not found');
  return getComputedStyle(element);
};
async function plans() {
  planningApi(fuelCafePlan());
  mountApp();
  addStyles();
  await pickStart();
  await plan('to the mall');
}

it('has the request and "Edit" in the bar at the top, on one line', async () => {
  await plans();
  const bar = document.querySelector('.wf-top-bar');
  expect([...(bar?.children ?? [])].slice(1).map((c) => c.textContent)).toEqual([
    'to the mall',
    'Edit',
  ]);
  expect(style(bar?.querySelector('.wf-top-bar-text')).whiteSpace).toBe('nowrap');
  expect(style(bar?.querySelector('.wf-top-bar-text')).textOverflow).toBe('ellipsis');
  expect(style(bar?.querySelector('button')).minHeight).toBe('44px');
  expect(style(bar?.querySelector('button')).minWidth).toBe('44px');
  await press('Edit');
  expect(document.querySelector('textarea')?.value).toBe('to the mall');
});

it('never wraps the mode labels, and keeps room for a scrollbar', () => {
  expect(rule(planning, '.wf-mode')).toContain('white-space: nowrap');
  expect(rule(base, '.wf-shell-panel')).toContain('scrollbar-gutter: stable');
});

it('has no border around the start search, and the list below it over the whole width', () => {
  planningApi(fuelCafePlan());
  mountApp();
  addStyles();
  const input = field('Search for a starting place');
  expect(style(input.closest('form')).display).toBe('grid');
  expect(style(input).borderTopWidth).toBe('0px');
  expect(style(input).height).toBe('44px');
  expect(planning).toMatch(/\.wf-origin \.wf-suggestions \{\s*grid-column: 1 \/ -1;/);
});

it('has no box and no resize handle on the request, which scrolls when it is long', () => {
  const request = /\n\.wf-request-words > textarea \{([^}]*resize[^}]*)\}/.exec(planning)?.[1];
  expect(request).toContain('resize: none;');
  expect(request).toContain('overflow-y: auto;');
  expect(request).toContain('background: none;');
  // Two lines, up to four. e2e/start measures it.
  const both = /\.wf-request-words > textarea \{([^}]*grid-area[^}]*)\}/.exec(planning)?.[1];
  expect(both).toContain('border: 0;');
  expect(both).toContain('min-height: calc(2lh + 4px)');
  expect(both).toContain('max-height: calc(4lh + 4px)');
});

it('shows the button of a search once there are words, and for a start over the map when it is used', () => {
  // A destination can be filled in by the app: a mouse needs something to press then.
  expect(planning).toMatch(
    /\.wf-manual\s+\.wf-place-search\s+form:has\(input:placeholder-shown\)\s+> button:not/,
  );
  // Clipped, and not "display: none": Tab and a screen reader still reach it.
  const hidden = /button:not\(:focus-visible, \[aria-busy='true'\]\) \{([^}]*)\}/.exec(
    planning,
  )?.[1];
  expect(hidden).toContain('clip-path: inset(50%)');
  expect(hidden).not.toMatch(/display|visibility/);
  // The list needs the whole width, so the search lies under the button for the location.
  const wide = planning.slice(planning.indexOf('---- Start over the map'));
  expect(rule(wide, '.wf-shell--start .wf-origin > .wf-button')).toMatch(
    /position: relative;\s+z-index: 1;/,
  );
});

it('gives the shorter Start map of the narrowest phones the same scroll padding', () => {
  const narrow = base.slice(base.indexOf('html:has(', base.indexOf('@media (max-width: 380px)')));
  const height = /\sheight: (\d+)dvh/.exec(
    rule(narrow, '.wf-shell:has(.wf-start-stage) .wf-shell-map:not(:has(.map-unavailable))'),
  )?.[1];
  expect(Number(height)).toBeLessThan(30);
  expect(rule(narrow, 'html:has(.wf-start-stage)')).toContain(`scroll-padding-top: ${height}dvh`);
});
