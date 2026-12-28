// @vitest-environment jsdom
// How an answer opens: at the top, with the focus on its heading, and only when it is new. jsdom has
// no layout: what the Tab key then reaches and what is in view is in e2e/planOpens.spec.ts.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanTurnResponse } from '@wayfinder/shared';
import { PlanSelector } from '../../src/planning/PlanSelector';
import { plansOf } from '../../src/planning/SolvedFlow';
import {
  fuelCafePlan,
  mallClarification,
  noFeasiblePlan,
  winnerWithAlternatives,
} from '../fixtures/increment2';
import { mountApp, pass, press, unmountApp } from '../navigationHelpers';
import { cleanup, render } from '../ui/helpers';
import { pickStart, plan, planningApi } from './planningHelpers';

const intoView = vi.fn();
let focus: { mock: { calls: unknown[][]; contexts: unknown[] }; mockClear: () => void };
beforeEach(() => {
  Element.prototype.scrollIntoView = intoView;
  focus = vi.spyOn(HTMLElement.prototype, 'focus');
});
afterEach(() => {
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView'); // jsdom has none
  intoView.mockClear();
  vi.restoreAllMocks();
});

describe('in the App', () => {
  afterEach(unmountApp);

  const REQUEST = 'Avalon Mall with a gas stop and a coffee';
  const panel = () => document.querySelector('.wf-shell-panel')!;
  const body = () => document.querySelector('.wf-shell-panel-body')!;
  /** What is in the card of the plans above its button. Not there on Start. */
  const card = () => document.querySelector('.wf-planning-body');
  const page = document.documentElement;
  const scrollTo = (to: number) => {
    panel().scrollTop = to;
    body().scrollTop = to;
    if (card()) card()!.scrollTop = to;
    page.scrollTop = to;
  };
  /** The body of the floating panel, or the card in it, the panel beside the map, and a phone's page. */
  const scrolled = () => [
    Math.max(body().scrollTop, card()?.scrollTop ?? 0),
    panel().scrollTop,
    page.scrollTop,
  ];
  const heading = () => document.querySelector('.wf-plans h2');
  const headingFocused = () => heading() !== null && document.activeElement === heading();

  async function start(answer: PlanTurnResponse) {
    const api = planningApi(answer);
    mountApp();
    await pickStart();
    scrollTo(300);
    return api;
  }

  it.each([
    ['a plan', winnerWithAlternatives, 'Your trip to'],
    ['one plan', fuelCafePlan, 'Your trip to'],
    ['no plan fits', noFeasiblePlan, 'We found no way to arrive by 3:10 PM'],
  ])('opens at the top with the focus on the heading: %s', async (_, answer, words) => {
    await start(answer());
    focus.mockClear();
    await plan(REQUEST);
    expect(heading()?.textContent).toContain(words);
    expect(headingFocused()).toBe(true);
    expect(scrolled()).toEqual([0, 0, 0]);
    // The browser itself scrolls to what gets the focus, unless it is told not to.
    const at = focus.mock.contexts.indexOf(heading());
    expect(focus.mock.calls[at]).toEqual([{ preventScroll: true }]);
    expect(intoView).not.toHaveBeenCalled();
  });

  it('opens at the top for a new ranking too, with the focus still on the menu', async () => {
    await start(winnerWithAlternatives());
    await plan(REQUEST);
    const others = fetch;
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
      if (!path.endsWith('/rerank')) return others(path, init);
      const proposalId = 'aaaaaaaa-6a52-4b8f-9f0e-7a112f4f3f1f';
      return Promise.resolve(
        Response.json({ ...winnerWithAlternatives(), proposalId, objective: 'fewest_stops' }),
      );
    });
    const before = heading();
    scrollTo(80);
    const select = document.querySelector<HTMLSelectElement>('.wf-optimize select')!;
    act(() => {
      select.focus();
      select.value = 'fewest_stops';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await pass();
    expect(heading()).not.toBe(before);
    const chosen = document.querySelector<HTMLSelectElement>('.wf-optimize select')!;
    expect(chosen).not.toBe(select);
    expect(document.activeElement).toBe(chosen);
    expect(chosen.value).toBe('fewest_stops');
    expect(scrolled()).toEqual([0, 0, 0]);
  });

  it.each([
    ['Review', 'Review trip', 'Back to plans'],
    ['History', 'History', 'Back to planning'],
    ['Preferences', 'Preferences', 'Back to planning'],
  ])('opens %s at its top, and the plan again when the user comes back', async (_, there, back) => {
    await start(winnerWithAlternatives());
    await plan(REQUEST);
    scrollTo(300);
    await press(there);
    expect(scrolled()).toEqual([0, 0, 0]);
    focus.mockClear();
    scrollTo(60);
    await press(back);
    expect(heading()?.closest('[hidden]')).toBeNull();
    // It is not a new answer: the focus is not taken to its heading.
    expect(focus.mock.contexts).not.toContain(heading());
    expect(scrolled()).toEqual([0, 0, 0]);
    expect(intoView).not.toHaveBeenCalled();
  });

  it('opens every other stage at its top too', async () => {
    const api = await start(mallClarification());
    let answer: (response: Response) => void = () => undefined;
    api.answer = () => new Promise<Response>((resolve) => (answer = resolve));
    await plan(REQUEST);
    expect(document.querySelector('.wf-planning')?.textContent).toContain('Planning your trip');
    expect(scrolled()).toEqual([0, 0, 0]);

    scrollTo(300);
    answer(Response.json(mallClarification()));
    await pass();
    expect(document.querySelector('.wf-candidate')).not.toBeNull();
    expect(scrolled()).toEqual([0, 0, 0]);

    api.answer = () => Response.json(fuelCafePlan());
    act(() => document.querySelector<HTMLButtonElement>('.wf-candidate-select')?.click());
    await pass();
    await press('Review trip');
    scrollTo(300);
    await press('Save for later');
    expect(document.body.textContent).toContain('Trip saved');
    expect(scrolled()).toEqual([0, 0, 0]);

    // Start has a column of its own that scrolls.
    const column = document.querySelector('.wf-start-column')!;
    column.scrollTop = 300;
    scrollTo(300);
    await press('Plan another trip');
    expect(document.activeElement?.textContent).toBe('Where to?');
    expect([...scrolled(), column.scrollTop]).toEqual([0, 0, 0, 0]);
  });

  it('leaves History alone when the answer comes under it, and then opens at the top', async () => {
    const api = await start(winnerWithAlternatives());
    let answer: (response: Response) => void = () => undefined;
    api.answer = () => new Promise<Response>((resolve) => (answer = resolve));
    await plan(REQUEST);
    await press('History');
    scrollTo(60);
    answer(Response.json(winnerWithAlternatives()));
    await pass();
    expect(heading()).not.toBeNull();
    expect(scrolled()).toEqual([60, 60, 60]); // the user is reading History
    await press('Back to planning');
    expect(headingFocused()).toBe(false);
    expect(scrolled()).toEqual([0, 0, 0]);
  });

  it('says nothing about an answer that is gone: the hidden text goes with it', async () => {
    const heard = () => document.getElementById('wf-announce')?.textContent;
    const api = await start(noFeasiblePlan());
    await plan(REQUEST);
    expect(heard()).toContain('We found no way to arrive by 3:10 PM');
    // A plan in its place, straight from "no plan".
    api.answer = () => Response.json(winnerWithAlternatives());
    await press('Edit');
    expect(heard()).toBe('');
    await plan(REQUEST);
    expect(heading()?.textContent).toContain('Your trip to');
    expect(heard()).toBe('');
    // The question of a clarification, once it was answered.
    api.answer = () => Response.json(mallClarification());
    await press('Edit');
    await plan(REQUEST);
    expect(heard()).toMatch(/results from Google/);
    api.answer = () => Response.json(winnerWithAlternatives());
    act(() => document.querySelector<HTMLButtonElement>('.wf-candidate-select')?.click());
    await pass();
    expect(heading()?.textContent).toContain('Your trip to');
    expect(heard()).toBe('');
  });

  it('puts the cursor at the end of the words with "Change your request"', async () => {
    const answer = { ...noFeasiblePlan(), options: [] };
    await start(answer);
    await plan(REQUEST);
    await press('Change your request');
    const words = document.querySelector('textarea');
    expect(document.activeElement).toBe(words);
    expect(words?.value).toBe(REQUEST);
    expect(words?.selectionStart).toBe(REQUEST.length);
  });

  it('shows an opened option from its top, and moves no focus: the answer is the same', async () => {
    await start(noFeasiblePlan());
    await plan(REQUEST);
    scrollTo(200);
    await press('See this plan');
    expect(scrolled()).toEqual([0, 0, 0]);
    expect(headingFocused()).toBe(false);
  });
});

describe('PlanSelector', () => {
  afterEach(cleanup);

  const plans = plansOf(winnerWithAlternatives());
  const selector = (selected: number) => (
    <PlanSelector
      plans={plans}
      selected={selected}
      timeZone="America/St_Johns"
      onSelect={() => undefined}
    />
  );
  it('moves the focus with the arrow keys without scrolling the panel', () => {
    render(selector(0));
    const [first, second] = document.querySelectorAll<HTMLElement>('[role=radio]');
    const right = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true });
    act(() => void first?.dispatchEvent(right));
    expect(document.activeElement).toBe(second);
    expect(focus.mock.calls.at(-1)).toEqual([{ preventScroll: true }]);
  });
});
