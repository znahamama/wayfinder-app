// @vitest-environment jsdom
// [UX-08] The places of a clarification on the map: numbered like their rows, leading to them, and
// never choosing one or sending a position back.
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { PlanTurnResponse } from '@wayfinder/shared';
import { locatedClarification, mallClarification, mappedPlan } from '../fixtures/increment2';
import { clickableMarkers, marker } from '../map/mapMock';
import { mountApp, pass, press, text, unmountApp } from '../navigationHelpers';
import { pickStart, plan, planningApi } from './planningHelpers';

vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
});
vi.mock('@vis.gl/react-google-maps', async () => (await import('../map/mapMock')).mapMock());
afterEach(unmountApp);

const START_AT = { lat: 47.5738, lng: -52.7329 };
const rows = () => [...document.querySelectorAll<HTMLElement>('.wf-candidate')];
const select = (i: number) => {
  const button = rows()[i]?.querySelector<HTMLButtonElement>('.wf-candidate-select');
  if (!button) throw new Error(`no row ${i}`);
  return button;
};
const activeRows = () => rows().map((r) => r.matches('.wf-candidate--active'));
const activePins = () =>
  clickableMarkers().map((m) => m.querySelector('.wf-result-pin--active') !== null);
/** Moves of a real pointer: more than one, each somewhere else. */
const over = (element: HTMLElement) =>
  act(() => {
    for (const clientX of [1, 2]) {
      element.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX }));
    }
  });
const out = (element: HTMLElement) =>
  act(() => {
    element.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
  });

async function start(answer: PlanTurnResponse) {
  const api = planningApi(answer, START_AT);
  mountApp();
  await pickStart();
  await plan('Drive me to the mall, and I need gas on the way');
  return api;
}

it('pins only the results with a location, numbered like their rows', async () => {
  await start(locatedClarification());
  expect(rows().map((r) => r.querySelector('.wf-result-number')?.textContent)).toEqual([
    '1',
    '2',
    '3',
  ]);
  expect(clickableMarkers().map((m) => [m.title, m.textContent])).toEqual([
    ['Result 1, Avalon Mall', '1'],
    ['Result 3, Avalon Mall Food Court', '3'],
  ]);
  expect(text()).toContain('3 results from Google');
  expect(document.getElementById('wf-announce')?.textContent).toContain('3 results from Google');
});

it('shows the start alone when no result has a location', async () => {
  await start(mallClarification());
  expect(clickableMarkers()).toHaveLength(0);
  expect(marker('Start').dataset.at).toBe('47.5738,-52.7329');
});

it('shows a searched start while planning, from its location', async () => {
  const api = planningApi(mallClarification(), START_AT);
  api.answer = () => new Promise<Response>(() => undefined);
  mountApp();
  await pickStart();
  expect(marker('Start').dataset.at).toBe('47.5738,-52.7329');
  await plan('to the mall');
  expect(marker('Start').dataset.at).toBe('47.5738,-52.7329');
});

it('leads from a pin to its row, and selects nothing', async () => {
  const api = await start(locatedClarification());
  const scrolled = vi.fn();
  for (const row of rows()) row.scrollIntoView = () => void scrolled(rows().indexOf(row));
  const before = api.calls.length;
  act(() => marker('Result 3').click());
  // Not in the same task: the Enter that activated the pin would press the button.
  expect(document.activeElement).not.toBe(select(2));
  await pass();
  expect(document.activeElement).toBe(select(2));
  expect(scrolled.mock.calls).toEqual([[2]]);
  expect(activeRows()).toEqual([false, false, true]);
  expect(activePins()).toEqual([false, true]);
  const held = new KeyboardEvent('keydown', {
    key: 'Enter',
    repeat: true,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    select(2).dispatchEvent(held);
  });
  expect(held.defaultPrevented).toBe(true);
  expect(api.calls).toHaveLength(before);
  expect(text()).toContain('Which one do you mean?');
});

it('highlights the pin of the row that is hovered or focused', async () => {
  await start(locatedClarification());
  const [first] = rows();
  if (!first) throw new Error('no rows');
  over(first);
  expect(activePins()).toEqual([true, false]);
  out(first);
  expect(activePins()).toEqual([false, false]);
  act(() => select(2).focus());
  expect(activePins()).toEqual([false, true]);
  act(() => select(2).blur());
  expect(activePins()).toEqual([false, false]);
});

it('ignores a row that scrolls under a resting pointer, until the pointer moves', async () => {
  await start(locatedClarification());
  act(() => marker('Result 3').click());
  await pass();
  const [first] = rows();
  if (!first) throw new Error('no rows');
  for (let i = 0; i < 2; i++) {
    act(() => {
      first.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 7 }));
    });
  }
  expect(activePins()).toEqual([false, true]);
  over(first);
  expect(activePins()).toEqual([true, false]);
});

it('keeps a pin raised while it is pressed, when that takes the focus from its row', async () => {
  await start(locatedClarification());
  act(() => select(2).focus());
  act(() => marker('Result 3').focus());
  expect(activePins()).toEqual([false, true]);
});

it('never sends a position back, from the start to a saved trip', async () => {
  const api = await start(locatedClarification());
  const chosen = mappedPlan();
  api.answer = () => Response.json(chosen);
  act(() => marker('Result 3').click());
  await pass();
  act(() => select(2).click());
  await pass();
  await press('Review trip');
  await press('Save for later');
  expect(text()).toContain('Trip saved');
  const turns = api.sent('/ai/plan-turn');
  expect(turns[1]?.body).toMatchObject({
    selections: [{ offerId: 'of_1', slot: 'destination', ref: 'pl_mall3' }],
  });
  const sent = JSON.stringify(api.calls);
  expect(sent).not.toMatch(/location|"lat"|"lng"|47\.5738|47\.5606/);
  expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toMatch(/47\.5/);
});
