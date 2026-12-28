// @vitest-environment jsdom
// The smaller stages on their own: choosing a plan by keyboard, the clarification rows, the no-plan
// headline, and the manual route's arrival.
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlanTurnResponse } from '@wayfinder/shared';
import { ClarifyView } from '../../src/planning/ClarifyView';
import { NoPlanView } from '../../src/planning/NoPlanView';
import { PlanSelector } from '../../src/planning/PlanSelector';
import { plansOf } from '../../src/planning/SolvedFlow';
import { RouteSummary } from '../../src/RouteSummary';
import type { ShownPlan } from '../../src/planning/types';
import type { Journey } from '../../src/useJourney';
import {
  fuelCafePlan,
  mallClarification,
  noFeasiblePlan,
  winnerWithAlternatives,
} from '../fixtures/increment2';
import { cleanup, render } from '../ui/helpers';

afterEach(cleanup);
const none = () => undefined;

describe('the plan selector', () => {
  it('is a radio group: arrow keys move the selection and focus, with one tab stop', () => {
    const answer = winnerWithAlternatives();
    const plans = plansOf(answer);
    let selected = 0;
    const onSelect = vi.fn((i: number) => (selected = i));
    const draw = () =>
      render(
        <PlanSelector
          plans={plans}
          selected={selected}
          timeZone={answer.timeZone}
          onSelect={onSelect}
        />,
      );
    draw();
    const radios = () => [...document.querySelectorAll<HTMLButtonElement>('[role=radio]')];
    expect(document.querySelector('[role=radiogroup]')?.getAttribute('aria-label')).toBe(
      'Choose one of 3 ways',
    );
    expect(radios().map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    const key = (target: HTMLElement | undefined, name: string): void => {
      act(() => {
        target?.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
      });
    };
    key(radios()[0], 'ArrowRight');
    expect(onSelect).toHaveBeenLastCalledWith(1);
    key(radios()[0], 'ArrowLeft'); // wraps to the last
    expect(onSelect).toHaveBeenLastCalledWith(2);
    key(radios()[0], 'End');
    expect(onSelect).toHaveBeenLastCalledWith(2);
    cleanup();
    selected = 2;
    draw();
    expect(radios().map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true']);
    expect(radios().map((r) => r.tabIndex)).toEqual([-1, -1, 0]);
  });
});

describe('a plan in the selector', () => {
  const [first, second, third] = plansOf(winnerWithAlternatives());
  if (!first || !second || !third) throw new Error('fixture');
  const direct = {
    ...third,
    variant: { ...third.variant, stops: third.variant.stops.slice(-1) },
  };
  const rows = () => [...document.querySelectorAll('[role=radio]')];
  /** What is seen, part by part, and then what only a screen reader hears. */
  const parts = (row: Element | undefined) => [
    row?.firstElementChild?.className,
    ...['.wf-plan-row-time', '.wf-plan-row-name', '.wf-plan-tag', ':scope > .wf-sr-only'].map(
      (part) => row?.querySelector(part)?.textContent ?? null,
    ),
  ];

  it('tells plans with the same stops apart by the street, and without one by the distance', () => {
    const at = (plan: ShownPlan, shortAddress: string | undefined): ShownPlan => ({
      ...plan,
      variant: {
        ...plan.variant,
        stops: plan.variant.stops.map((stop, i) => ({
          ...stop,
          name: i === 0 ? 'Irving Oil' : stop.name,
          ref: i === 0 ? `pl_${shortAddress ?? plan.label}` : stop.ref,
          ...(i === 0 && shortAddress && { shortAddress }),
        })),
      },
    });
    const apart = (streets: (string | undefined)[]) => {
      render(
        <PlanSelector
          plans={[first, second].map((plan, i) =>
            at(
              {
                ...plan,
                variant: { ...first.variant, ...plan.variant, stops: first.variant.stops },
              },
              streets[i],
            ),
          )}
          selected={0}
          timeZone="America/St_Johns"
          onSelect={none}
        />,
      );
      const said = rows().map((row) => row.querySelector('.wf-plan-row-way')?.textContent);
      // The street is on a line of its own: a comma before it is heard and not seen.
      for (const seen of rows().map((row) => row.cloneNode(true) as Element)) {
        seen.querySelectorAll('.wf-sr-only').forEach((part) => part.remove());
        expect(seen.textContent).not.toContain(',');
      }
      cleanup();
      return said;
    };
    expect(apart(["52 Kenmount Rd, St. John's", "1 Water St, St. John's"])).toEqual([
      expect.stringMatching(/^via Irving Oil.*, 52 Kenmount Rd$/),
      expect.stringMatching(/^via Irving Oil.*, 1 Water St$/),
    ]);
    for (const said of apart([undefined, undefined])) {
      expect(said).toMatch(/, ([\d.]+ k?m away|plan \d)$/);
    }
  });

  it('has a circle, the minutes, the way and one tag, and the arrival only for the ear', () => {
    render(
      <PlanSelector
        plans={[first, second, direct]}
        selected={0}
        timeZone="America/St_Johns"
        onSelect={none}
      />,
    );
    const heard = /^, arrives 3:5\d PM NT$/;
    expect(parts(rows()[0])).toEqual([
      'wf-plan-circle',
      '26 min',
      // Another plan stops at the same names, so more of the way follows.
      'via Iceberg Fuels + Kittiwake Coffee',
      'Best',
      expect.stringMatching(heard),
    ]);
    // Without a stop it is the distance, and that is not said twice.
    const [, , way, tag, arrival] = parts(rows()[2]);
    expect(way).toMatch(/^[\d.]+ km$/);
    expect(tag).not.toMatch(/km/);
    expect(arrival).toMatch(heard);
    for (const row of rows()) {
      expect(row.querySelectorAll('.wf-plan-tag').length).toBeLessThan(2);
      const seen = row.cloneNode(true) as Element;
      seen.querySelectorAll('.wf-sr-only').forEach((part) => part.remove());
      expect(seen.textContent).not.toMatch(/\d:\d\d/);
    }
  });
});

describe('clarification rows', () => {
  it('offers a single place with its address, and plans nothing before it is picked', () => {
    const asked = mallClarification();
    const [only] = asked.options;
    if (!only) throw new Error('fixture');
    const question = 'I could not find "Avlaon Mall". Did you mean this place?';
    const single = PlanTurnResponse.parse({ ...asked, question, options: [only] });
    if (single.kind !== 'clarification') throw new Error('fixture');
    const onPick = vi.fn();
    render(<ClarifyView clarification={single} onPick={onPick} />);
    expect(document.querySelector('h2')?.textContent).toBe(question);
    expect(document.body.textContent).toContain('1 result from Google');
    const rows = [...document.querySelectorAll('.wf-candidate')];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("11 Example Road, St. John's");
    expect(onPick).not.toHaveBeenCalled();
    act(() => rows[0]?.querySelector('button')?.click());
    expect(onPick).toHaveBeenCalledExactlyOnceWith(only);
  });

  it('shows the straight-line distance only when the server gave one', () => {
    const asked = mallClarification();
    const [first, second] = asked.options;
    if (!first || !second) throw new Error('fixture');
    const withoutDistance = { ...second };
    delete withoutDistance.distanceFromOriginM;
    render(
      <ClarifyView clarification={{ ...asked, options: [first, withoutDistance] }} onPick={none} />,
    );
    const rows = [...document.querySelectorAll('.wf-candidate')];
    expect(rows[0]?.textContent).toContain('2.4 km from start in a straight line');
    expect(rows[1]?.textContent).not.toContain('from start');
    expect(document.body.textContent).toContain('2 results from Google');
  });
});

describe('the no-plan headline', () => {
  it('names the deadline when it is what could not be met, and the message stays verbatim', () => {
    const answer = noFeasiblePlan();
    render(<NoPlanView answer={answer} onOpen={none} />);
    expect(document.querySelector('h2')?.textContent).toBe('We found no way to arrive by 3:10 PM');
    // The words of the server are in "How we chose".
    expect(document.querySelector('.wf-how')?.textContent).toContain(answer.message);
  });

  it('is neutral otherwise', () => {
    const answer = { ...noFeasiblePlan(), binding: ['Something else'] };
    render(<NoPlanView answer={answer} onOpen={none} />);
    expect(document.querySelector('h2')?.textContent).toBe('We found no plan that fits');
    expect(document.querySelector('.wf-no-plan')?.textContent).toContain('Something else');
    expect(document.querySelector('.wf-how')?.textContent).toContain(answer.message);
  });
});

describe('the manual route', () => {
  it('has the minutes first, and says that they and the arrival count driving only', () => {
    const journey = {
      picks: { origin: null, stop: null, destination: null },
      preview: {
        route: fuelCafePlan().route,
        proposal: null,
        stale: false,
        loading: false,
        error: null,
      },
      recalculate: none,
    } as unknown as Journey;
    render(<RouteSummary journey={journey} onOpenHistory={none} />);
    const figures = document.querySelector('.wf-route-figures') ?? document.body;
    expect(figures.querySelector('.wf-route-time')?.textContent).toBe('9 min');
    // The sentence about the stops comes right after them, before the drives.
    expect(document.body.textContent).toMatch(
      /9 minArrive 3:39 PM NT, driving onlyTime spent at the stop is not included\.5\.9 km/,
    );
    expect(document.querySelector('h2')?.textContent).toBe('Your route');
  });
});
