// @vitest-environment jsdom
// The motion of the final polish: one pulse, panels that grow when they open, and pins that step
// back. All of it is CSS and is off with reduced motion. jsdom runs no animation, so the style
// sheets are read, and the elements they need are checked.
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  fuelCafePlan,
  locatedClarification,
  mappedPlan,
  tripViewDone,
} from '../fixtures/increment2';
import { ConfirmedView } from '../../src/planning/ConfirmedView';
import { DoneView } from '../../src/trip/DoneView';
import { clickableMarkers, marker } from '../map/mapMock';
import { mountApp, unmountApp } from '../navigationHelpers';
import { cleanup, css, render, rule } from '../ui/helpers';
import { pickStart, plan, planningApi } from './planningHelpers';

vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
});
vi.mock('@vis.gl/react-google-maps', async () => (await import('../map/mapMock')).mapMock());
afterEach(() => {
  unmountApp();
  cleanup();
});

const sheet = css('styles/planning.css');
const none = () => undefined;
async function start(answer: Parameters<typeof planningApi>[0]) {
  const api = planningApi(answer);
  mountApp();
  await pickStart();
  await plan('to the mall');
  return api;
}

it('turns every new motion off with reduced motion', () => {
  const calm = sheet.slice(sheet.lastIndexOf('@media (prefers-reduced-motion: reduce)'));
  expect(rule(calm, '.wf-pulse')).toContain('animation: none');
  expect(rule(calm, '.wf-grow--open, .wf-stop-pin, .wf-result-pin')).toContain('transition: none');
  expect(rule(calm, '.wf-how[open]::details-content')).toContain('transition: none');
});

it('keeps every new motion between 150 and 500 ms', () => {
  const tokens = css('styles/tokens.css');
  const ms = (name: string) =>
    Number(new RegExp(`--wf-${name}: (\\d+)ms;`).exec(tokens)?.[1] ?? NaN);
  expect(ms('duration-grow')).toBeGreaterThanOrEqual(150);
  expect(ms('duration-grow')).toBeLessThanOrEqual(400);
  expect(ms('duration-pulse')).toBe(500);
});

it.each([
  ['Trip saved', <ConfirmedView key="saved" />],
  [
    'Done',
    <DoneView key="done" view={tripViewDone()} names={null} finishedAt={null} onClose={none} />,
  ],
])('pulses the check of "%s" once, and never again', (_, screen) => {
  const shown = render(screen);
  const check = shown.querySelector('.wf-pulse');
  expect(check?.getAttribute('aria-hidden')).toBe('true');
  expect(check?.textContent).toBe('');
  // React listens for the prefixed name where the browser has no AnimationEvent, as jsdom.
  act(() => {
    for (const name of ['animationend', 'webkitAnimationEnd']) {
      check?.dispatchEvent(new Event(name, { bubbles: true }));
    }
  });
  // Hidden and shown again, there is nothing left to play.
  expect(shown.querySelector('.wf-pulse')).toBeNull();
  expect(shown.querySelector('.wf-done-icon--ok')).toBe(check);
});

it('has no pulse on a trip that was cancelled', () => {
  const view = { ...tripViewDone(), status: 'cancelled' as const };
  const shown = render(<DoneView view={view} names={null} finishedAt={null} onClose={none} />);
  expect(shown.querySelector('.wf-pulse')).toBeNull();
});

it('grows a stop card and a requirement line in place, and hides what is closed', async () => {
  await start(fuelCafePlan());
  for (const button of [
    document.querySelector<HTMLElement>('.wf-stop-card .wf-expand'),
    document.querySelector<HTMLElement>('.wf-met-line'),
  ]) {
    const panel = document.getElementById(button?.getAttribute('aria-controls') ?? '');
    const grow = panel?.parentElement;
    expect(grow?.className).toBe('wf-grow');
    expect(panel?.hidden).toBe(true);
    act(() => button?.click());
    expect(grow?.className).toBe('wf-grow wf-grow--open');
    expect(panel?.hidden).toBe(false);
    act(() => button?.click());
    expect(grow?.className).toBe('wf-grow');
    expect(panel?.hidden).toBe(true);
    expect(document.getElementById(panel?.id ?? '')).toBe(panel); // the same element throughout
  }
});

it('takes no room while closed, closes at once, and stops clipping once open', () => {
  // Out of the flow: no row, no gap. A negative margin would still leave the gap of the grid.
  expect(rule(sheet, '.wf-grow')).toContain('position: absolute');
  expect(rule(sheet, '.wf-grow')).not.toMatch(/transition|margin/);
  expect(rule(sheet, '.wf-grow--open')).toContain('position: static');
  expect(rule(sheet, '.wf-grow--open')).toContain('overflow: visible');
  expect(rule(sheet, '.wf-how::details-content')).not.toContain('transition');
  expect(rule(sheet, '.wf-how[open]::details-content')).toContain('overflow: visible');
});

const dimmed = () =>
  [...document.querySelectorAll('.wf-pin--dimmed')].map(
    (pin) => pin.closest<HTMLElement>('[data-at]')?.title,
  );

it('dims only the other stops while one is focused, and they still take the click', async () => {
  await start(mappedPlan());
  expect(dimmed()).toEqual([]);
  act(() => marker('Stop 2').click());
  expect(dimmed()).toEqual([marker('Stop 1').title]);
  act(() => marker('Stop 1').click());
  expect(dimmed()).toEqual([marker('Stop 2').title]);
  act(() => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(dimmed()).toEqual([]);
});

it('dims the other results only while a result with a pin is active', async () => {
  await start(locatedClarification());
  const [first, second, third] = [
    ...document.querySelectorAll<HTMLButtonElement>('.wf-candidate-select'),
  ];
  expect(clickableMarkers()).toHaveLength(2); // the second result has no location
  act(() => first?.focus());
  expect(dimmed()).toEqual([marker('Result 3').title]);
  act(() => second?.focus());
  expect(dimmed()).toEqual([]);
  act(() => third?.focus());
  expect(dimmed()).toEqual([marker('Result 1').title]);
});

it('gives a dimmed pin its full strength under the pointer and the keyboard focus', () => {
  expect(rule(sheet, '.wf-pin--dimmed')).toContain('opacity: 0.5');
  const full = rule(
    sheet,
    '.wf-pin--dimmed:hover, gmp-advanced-marker:focus-visible .wf-pin--dimmed',
  );
  expect(full).toContain('opacity: 1');
});
