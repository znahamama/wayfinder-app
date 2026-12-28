// @vitest-environment jsdom
// The order of the Plans stage. In the code, on the screen and for the Tab key it is the same: the
// blocks are in the document in this order, and no style moves them. In the real App.
import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import type { PlanTurnResponse } from '@wayfinder/shared';
import { fuelCafePlan, noFeasiblePlan, winnerWithAlternatives } from '../fixtures/increment2';
import { addStyles, mountApp, pass, press, text, unmountApp } from '../navigationHelpers';
import { pickStart, plan, planningApi } from './planningHelpers';

afterEach(unmountApp);

const WARNING = 'Traffic data is missing for part of this route.';

async function start(answer: PlanTurnResponse) {
  planningApi(answer);
  mountApp();
  addStyles();
  await pickStart();
  await plan('Avalon Mall with a gas stop and a coffee');
}

const BLOCKS: readonly (readonly [string, string])[] = [
  ['.wf-trip-head', 'heading'],
  ['.wf-plan-summary', 'numbers'],
  ['.wf-no-plan', 'why no plan fits'],
  ['.wf-optimize', 'choice and order'],
  ['.wf-banner', 'ranking notice'],
  ['.wf-plan-list', 'plans'],
  ['.wf-your-trip', 'trip'],
  ['[aria-label="Ways to make it work"]', 'options'],
  ['.wf-plan-end', 'end'],
];
const stage = () => {
  const found = document.querySelector<HTMLElement>('.wf-plans');
  if (!found) throw new Error('no plans');
  return found;
};
/** The blocks as they are in the document. A block that is not known here fails the test. */
const order = () =>
  [...stage().children].map(
    (child) => BLOCKS.find(([selector]) => child.matches(selector))?.[1] ?? child.className,
  );

/** What the Tab key reaches, in its order: the document's, as nothing has a tabindex above 0. */
function tabStops() {
  const all = [...document.querySelectorAll<HTMLElement>('main button, main select, main summary')];
  expect(document.querySelector('[tabindex]:not([tabindex="0"], [tabindex="-1"])')).toBeNull();
  /** Inside a closed section. The section's own summary is outside of it. */
  const closed = (element: HTMLElement) => {
    const outside = element.matches('summary') ? element.parentElement?.parentElement : element;
    return Boolean(outside?.closest('details:not([open])'));
  };
  return all
    .filter((element) => element.tabIndex >= 0 && !element.closest('[hidden]') && !closed(element))
    .filter((element) => !(element as HTMLButtonElement).disabled)
    .map((element) =>
      element instanceof HTMLSelectElement
        ? element.labels[0]?.firstChild?.textContent
        : (element.getAttribute('aria-label') ?? element.textContent),
    );
}
/** The blocks are one under the other as in the document: no style puts one somewhere else. */
function expectNothingMoved(): void {
  expect(getComputedStyle(stage()).display).toBe('block');
  for (const child of stage().children) {
    const style = getComputedStyle(child);
    expect(style.position, child.className).not.toMatch(/absolute|fixed|sticky/);
    expect(style.float || 'none', child.className).toBe('none');
    expect(style.order || '0', child.className).toBe('0');
  }
}

const HEAD = ['Wayfinder, back to start', 'Preferences', 'History', 'Edit'];
const HOW = 'How we chose';
const MET = 'Your 2 requirements are met';
const CARDS = [
  expect.stringMatching(/^Details of stop 1/) as string,
  expect.stringMatching(/^Details of stop 2/) as string,
  expect.stringMatching(/^Details of the destination/) as string,
];
const selectPlan = (index: number) =>
  act(() => document.querySelectorAll<HTMLElement>('[role=radio]')[index]?.click());

it('has a plan with alternatives in the agreed order', async () => {
  await start(winnerWithAlternatives());
  expect(order()).toEqual(['heading', 'numbers', 'choice and order', 'plans', 'trip', 'end']);
  expectNothingMoved();
  expect(tabStops()).toEqual([
    ...HEAD,
    'Order',
    expect.stringContaining('3:56 PM'),
    ...CARDS,
    MET,
    HOW,
    'Review trip',
  ]);
});

it('has the warnings of an alternative on top, and its comparison in "How we chose"', async () => {
  const answer = winnerWithAlternatives();
  const other = answer.alternatives[1];
  if (!other) throw new Error('no alternative');
  other.warnings = [WARNING];
  await start(answer);
  expect(text()).not.toContain(WARNING);
  selectPlan(2);
  expect(order()).toEqual(['heading', 'numbers', 'choice and order', 'plans', 'trip', 'end']);
  expectNothingMoved();
  expect(document.querySelector('.wf-plan-summary')?.textContent).toContain(WARNING);
  expect(document.querySelector('.wf-how-short')?.textContent).toMatch(
    /Compared with the first plan: 1 minute longer/,
  );
  // One stop for the plans: the one that is chosen.
  expect(tabStops()).toEqual([
    ...HEAD,
    'Order',
    expect.stringContaining('3:57 PM'),
    ...CARDS,
    MET,
    HOW,
    'Review trip',
  ]);
});

it('reads without a choice of plan when there is only one', async () => {
  await start(fuelCafePlan());
  expect(order()).toEqual(['heading', 'numbers', 'choice and order', 'trip', 'end']);
  expectNothingMoved();
  expect(tabStops()).toEqual([...HEAD, 'Order', ...CARDS, MET, HOW, 'Review trip']);
});

it('has the reasons before the ways out when no plan fits, and an opened option as a plan', async () => {
  await start(noFeasiblePlan());
  // The heading is a part of the reason, and the options come right after it.
  expect(order()).toEqual(['why no plan fits', 'options', 'choice and order', 'end']);
  expect(document.querySelector('.wf-no-plan > :first-child')?.tagName).toBe('H2');
  expectNothingMoved();
  expect(tabStops()).toEqual([...HEAD, 'See this plan', 'Order', HOW]);

  await press('See this plan');
  expect(order()).toEqual(['heading', 'numbers', 'trip', 'end']);
  expectNothingMoved();
  expect(tabStops()).toEqual([
    ...HEAD,
    expect.stringMatching(/^Details of stop 1/),
    expect.stringMatching(/^Details of the destination/),
    MET,
    HOW,
    'Review trip',
    'Back to options',
  ]);
});

it('has a problem with ranking right after the select, with its button', async () => {
  await start(winnerWithAlternatives());
  const select = document.querySelector<HTMLSelectElement>('.wf-optimize select');
  if (!select) throw new Error('no select');
  // The small fake server does not know this request, so it fails.
  act(() => {
    select.value = 'accessible_first';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await pass();
  expect(order()).toEqual([
    'heading',
    'numbers',
    'choice and order',
    'ranking notice',
    'plans',
    'trip',
    'end',
  ]);
  expectNothingMoved();
  const stops = tabStops();
  expect(stops.indexOf('Retry')).toBe(stops.indexOf('Order') + 1);
  expect(stops[stops.indexOf('Retry') + 1]).toContain('3:56 PM');
  // The choice is again the one that the plans shown have.
  expect(select.value).toBe('fastest');
});

it.each([
  ['three plans', winnerWithAlternatives, 'Choose one of 3 ways'],
  ['one plan', fuelCafePlan, 'One way found'],
  // The ways out stand above it, right under the reason.
  ['no plan that fits', noFeasiblePlan, undefined],
])('has what there is to choose and the order on one line: %s', async (_, answer, title) => {
  await start(answer());
  const line = document.querySelector('.wf-optimize-line');
  if (!line) throw new Error('no line');
  expect(getComputedStyle(line).display).toBe('flex');
  expect(getComputedStyle(line).flexWrap).not.toBe('wrap');
  expect(line.querySelector('h3')?.textContent).toBe(title);
  expect(line.lastElementChild?.matches('label')).toBe(true);
  const options = [...line.querySelectorAll('option')].map((option) => option.textContent);
  expect(options).toEqual([
    'Fastest first',
    'Shortest first (fuel-use proxy)',
    'Accessible first',
    'Fewest stops first',
  ]);
});
