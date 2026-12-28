// @vitest-environment jsdom
// The list of the plans stays under the pointer when another plan has fewer warnings above it.
import { act, useState } from 'react';
import { afterEach, expect, it } from 'vitest';
import { useStill } from '../../src/planning/useStill';
import { cleanup, render } from '../ui/helpers';

afterEach(cleanup);

/** What the warnings take. jsdom has no layout, so the places are worked out here. */
let above = 0;
let choose: (plan: number) => void = () => undefined;
function Page() {
  const [plan, setPlan] = useState(0);
  const [list, hold] = useStill(plan);
  choose = (next) => {
    hold();
    above = next === 0 ? 100 : 20;
    setPlan(next);
  };
  return (
    <div className="wf-planning-body">
      <div className="wf-plans">
        <div className="wf-optimize">Choose one of 2 ways</div>
        <div ref={list} />
      </div>
    </div>
  );
}
const line = () => document.querySelector<HTMLElement>('.wf-optimize')!;
const card = () => document.querySelector<HTMLElement>('.wf-planning-body')!;
function open(scrollable: number) {
  above = 100;
  render(<Page />);
  let scrolled = 0;
  Object.defineProperties(card(), {
    clientHeight: { value: 400 },
    scrollHeight: { value: 400 + scrollable },
    scrollTop: {
      get: () => scrolled,
      set: (to: number) => (scrolled = Math.max(0, Math.min(scrollable, to))),
    },
  });
  const list = line().nextElementSibling!;
  const top = () => 200 + above + (parseFloat(line().style.marginTop) || 0) - scrolled;
  list.getBoundingClientRect = () => ({ top: top() }) as DOMRect;
  return top;
}

it('scrolls by as much as the part above changes', () => {
  const top = open(300);
  card().scrollTop = 150;
  const before = top();
  act(() => choose(1));
  expect([top(), card().scrollTop, line().style.marginTop]).toEqual([before, 70, '']);
  act(() => choose(0));
  expect([top(), card().scrollTop]).toEqual([before, 150]);
});

it('leaves the missing space above the line of the plans at the top, and takes it back', () => {
  const top = open(300);
  const before = top();
  act(() => choose(1));
  expect([top(), line().style.marginTop]).toEqual([before, '80px']);
  act(() => choose(0));
  expect([top(), line().style.marginTop]).toEqual([before, '']);
});
