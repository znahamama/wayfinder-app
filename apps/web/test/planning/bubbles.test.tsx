// @vitest-environment jsdom
// [UX-09] Choosing a plan on the map, by its bubble or its line, does exactly what the plan
// selector does.
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { winnerWithAlternatives } from '../fixtures/increment2';
import { bubbles, clickableLines, lines } from '../map/mapMock';
import { mountApp, press, text, unmountApp } from '../navigationHelpers';
import { COLOR } from '../../src/ui/tokens';
import { pickStart, plan, planningApi } from './planningHelpers';

vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
});
vi.mock('@vis.gl/react-google-maps', async () => (await import('../map/mapMock')).mapMock());
afterEach(unmountApp);

const radios = () => [...document.querySelectorAll<HTMLButtonElement>('[role=radio]')];
const live = () => document.getElementById('wf-announce')?.textContent;
const byBubble = (i: number) =>
  act(() => bubbles()[i]?.querySelector<HTMLElement>('.wf-bubble')?.click());
const byLine = (i: number) => act(() => lines()[i]?.click());
const bySelector = (i: number) => act(() => radios()[i]?.click());

async function start() {
  const api = planningApi(winnerWithAlternatives());
  mountApp();
  await pickStart();
  await plan('Avalon Mall with a gas stop and a coffee');
  return api;
}

/** Everything on screen that depends on the chosen plan. */
const shown = () => ({
  selector: radios().map((r) => r.getAttribute('aria-checked')),
  panel: document.querySelector('.wf-plans')?.textContent,
  trip: document.querySelector('.wf-itinerary')?.textContent,
  lines: lines().map((l) => l.dataset.color),
  bubbles: bubbles().map((b) => [b.title, b.querySelector('.wf-bubble')?.className]),
  live: live(),
});

it('updates the selector, panel, route and bubbles together, like the selector', async () => {
  await start();
  const before = shown();
  expect(before.selector).toEqual(['true', 'false', 'false']);
  byBubble(2);
  const bubble = shown();
  expect(bubble.selector).toEqual(['false', 'false', 'true']);
  expect(bubble.trip).toContain('Foghorn Gas');
  expect(before.trip).not.toContain('Foghorn Gas');
  expect(bubble.lines.map((c) => c === COLOR.accent)).toEqual([false, false, true]);
  expect(bubble.bubbles.map(([, name]) => name)).toEqual([
    'wf-bubble',
    'wf-bubble',
    'wf-bubble wf-bubble--selected',
  ]);
  expect(bubble.bubbles[2]?.[0]).toMatch(
    /^Foghorn Gas \+ Kittiwake Coffee, selected, 27 min, arrives \d+:\d\d PM NT$/,
  );
  expect(bubble.bubbles[0]?.[0]).toMatch(/^Select .+, 26 min, arrives \d+:\d\d PM NT$/);
  expect(bubble.live).toMatch(/^Foghorn Gas \+ Kittiwake Coffee selected, 27 min, arrives/);
  unmountApp();

  await start();
  bySelector(2);
  expect(shown()).toEqual(bubble);
});

it.each([
  ['its bubble', byBubble],
  ['its line', byLine],
  ['the selector', bySelector],
])('brings the bubble of a plan to the front when it is selected by %s', async (_, choose) => {
  await start();
  const heights = () => bubbles().map((bubble) => Number(bubble.dataset.z));
  for (const chosen of [1, 2, 0]) {
    choose(chosen);
    const top = heights()[chosen] ?? NaN;
    const others = heights().filter((__, i) => i !== chosen);
    expect(others).toHaveLength(2);
    for (const other of others) expect(top).toBeGreaterThan(other);
  }
});

it('does nothing new when the selected bubble is clicked', async () => {
  await start();
  byBubble(1);
  const once = shown();
  byBubble(1);
  expect(shown()).toEqual(once);
});

it('selects a plan by its line exactly as by its bubble', async () => {
  await start();
  byBubble(1);
  const bubble = shown();
  unmountApp();

  await start();
  expect(clickableLines()).toHaveLength(3);
  byLine(1);
  expect(shown()).toEqual(bubble);
  // The line of the plan shown takes the click and changes nothing.
  byLine(1);
  expect(shown()).toEqual(bubble);
});

it('confirms the same proposal and digest as the same plan from the selector', async () => {
  const chosen = winnerWithAlternatives().alternatives[1];
  const confirmed = [];
  for (const choose of [byBubble, byLine, bySelector]) {
    const api = await start();
    choose(2);
    await press('Review trip');
    expect(bubbles()).toHaveLength(0); // one route under review, nothing to choose
    expect(lines()).toHaveLength(1);
    expect(clickableLines()).toHaveLength(0);
    await press('Save for later');
    expect(text()).toContain('Trip saved');
    confirmed.push(api.sent('/confirm'));
    unmountApp();
  }
  expect(confirmed[0]).toEqual([
    {
      path: `/api/v1/proposals/${chosen?.proposalId}/confirm`,
      body: { planDigest: chosen?.planDigest },
    },
  ]);
  expect(confirmed[1]).toEqual(confirmed[0]);
  expect(confirmed[2]).toEqual(confirmed[0]);
});
