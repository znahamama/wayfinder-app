// @vitest-environment jsdom
// "How we chose": why this plan, the steps from the trace with their times, the counts in words and
// the technical details. Nothing here may say more than the answer does.
import { act } from 'react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConstraintSummary, TurnTrace } from '@wayfinder/shared';
import { HowWeChose } from '../../src/planning/HowWeChose';
import { StepList } from '../../src/planning/StepList';
import type { PlanAnswer, Solved } from '../../src/planning/types';
import { whyFirst } from '../../src/planning/whyFirst';
import {
  fuelCafePlan,
  noFeasiblePlan,
  trace,
  winnerWithAlternatives,
} from '../fixtures/increment2';
import { hasButton, mountApp, unmountApp } from '../navigationHelpers';
import { cleanup, css, render, rule } from '../ui/helpers';
import { pickStart, plan, planningApi } from './planningHelpers';

vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: () => null,
  useMap: () => null,
  useMapsLibrary: () => null,
}));
afterEach(() => {
  unmountApp();
  cleanup();
});

type Call = TurnTrace['toolCalls'][number];
const ok = (name: string, latencyMs = 300): Call => ({ name, ok: true, latencyMs });
const failed = (name: string, errorCode = 'provider_unavailable'): Call => ({
  name,
  ok: false,
  latencyMs: 40,
  errorCode,
});
const show = (answer: Solved, shown: TurnTrace | undefined = answer.trace) =>
  render(<StepList answer={answer} trace={shown} />);
const texts = (selector: string) =>
  [...document.querySelectorAll(selector)].map((element) => element.textContent);
/** As read aloud: the icon's "ok" is there, but only for screen readers. */
const rows = () => texts('.wf-step');
const RERANKED = {
  modelCalls: 0,
  toolCalls: [],
  inputTokens: 0,
  outputTokens: 0,
  estimatedCostUsd: 0,
};

describe('why this plan', () => {
  const first = (answer: PlanAnswer) =>
    whyFirst(answer, { variant: answer, kind: 'winner', label: '' });
  /** Three plans; the others are behind by these minutes and meters. */
  const three = (minutes: [number, number], meters: [number, number] = [200, 700]): PlanAnswer => {
    const answer = winnerWithAlternatives();
    return {
      ...answer,
      alternatives: answer.alternatives.map((other, i) => ({
        ...other,
        totalMinutesDifference: minutes[i]!,
        route: {
          ...other.route,
          distanceMeters: answer.route.distanceMeters + meters[i]!,
        },
      })),
    };
  };
  const alone = (patch: Partial<PlanAnswer> = {}): PlanAnswer => ({
    ...fuelCafePlan(),
    counts: { evaluated: 1, verified: 1 },
    rejected: [],
    allStopsRequired: true,
    ...patch,
  });
  const deadline = (marginMinutes: number | null, status: 'on_time' | 'late' = 'on_time') => ({
    localTime: '16:12',
    display: '4:12 PM NT today',
    status,
    marginMinutes,
  });

  it('says what put it first, in the words of the objective', () => {
    expect(first(three([4, 9]))).toBe('Fastest of the 3 plans shown.');
    expect(first({ ...three([4, 9]), objective: 'shortest_distance' })).toBe(
      'Shortest of the 3 plans shown.',
    );
    expect(first({ ...three([4, 9]), objective: 'accessible_first' })).toBe(
      'First of the 3 plans shown, by accessible stops, then time.',
    );
    const fewer = three([4, 9]);
    fewer.stops = fewer.stops.slice(1);
    expect(first({ ...fewer, objective: 'fewest_stops' })).toBe(
      'Fewest stops of the 3 plans shown.',
    );
  });

  it('claims no lead that nobody can see', () => {
    expect(first(three([0, 9]))).toBe('Tied for fastest of the 3 plans shown.');
    expect(first({ ...three([4, 9], [0, 700]), objective: 'shortest_distance' })).toBe(
      'Tied for shortest of the 3 plans shown.',
    );
    expect(first({ ...three([4, 9]), objective: 'fewest_stops' })).toBe(
      'Tied for fewest stops of the 3 plans shown.',
    );
  });

  it('adds the time to spare only when there is a deadline with a margin', () => {
    const answer = three([4, 9]);
    expect(first({ ...answer, deadline: deadline(23) })).toBe(
      'Fastest of the 3 plans shown. 23 min to spare.',
    );
    expect(first({ ...answer, deadline: deadline(-4, 'late') })).toBe(
      'Fastest of the 3 plans shown. 4 min over your deadline.',
    );
    expect(first({ ...answer, deadline: deadline(null) })).toBe('Fastest of the 3 plans shown.');
  });

  it('calls another plan only one of those shown', () => {
    const answer = three([4, 9]);
    const [other] = answer.alternatives;
    expect(whyFirst(answer, { variant: other!, kind: 'alternative', label: '' })).toBe(
      'One of the 3 plans shown.',
    );
  });

  it('calls it the only one that fits just when nothing was left unchecked', () => {
    expect(first(alone())).toBe('The only plan that fits.');
    const unchecked = 'The only one that fits of 3 plans checked on real routes.';
    expect(first(alone({ counts: { evaluated: 18, verified: 3 } }))).toBe(unchecked);
    const checked = { counts: { evaluated: 3, verified: 3 } };
    expect(first(alone(checked))).toBe('The only plan that fits.');
    expect(first(alone({ ...checked, notCompared: ['Gas station: and 2 more'] }))).toBe(unchecked);
    expect(first(alone({ ...checked, allStopsRequired: false }))).toBe(unchecked);
    expect(first(alone({ counts: { evaluated: 4, verified: 1 } }))).toBe(
      'The only plan checked on a real route, and it fits.',
    );
  });
});

const counts = () => texts('.wf-counts')[0];
describe('the counts', () => {
  it('are one sentence', () => {
    show({ ...fuelCafePlan(), counts: { evaluated: 20, verified: 5 } });
    expect(counts()).toBe('20 plans compared, 5 checked on real routes, 1 chosen.');
  });

  it('choose nothing when no plan fits', () => {
    show({ ...noFeasiblePlan(), counts: { evaluated: 1, verified: 1 } });
    expect(counts()).toBe('1 plan compared, 1 checked on a real route.');
  });
});

describe('the steps', () => {
  it('are one line each, in the order of the trace, with an icon for "ok"', () => {
    show(fuelCafePlan());
    expect(rows()).toEqual([
      'Read your request ok',
      'Found your destination ok 0.3 s',
      'Compared plans on real routes ok 1.4 s',
    ]);
    expect(texts('.wf-step .wf-sr-only')).toEqual([' ok', ' ok', ' ok']);
    expect(document.querySelectorAll('.wf-step > .wf-icon')).toHaveLength(3);
    // Otherwise the hidden "ok" makes the whole page longer than the window.
    expect(rule(css('styles/planning.css'), '.wf-step')).toContain('position: relative');
  });

  it('give no time for reading the request, nor one under 0.1 s', () => {
    const toolCalls = [
      ok('record_intent', 900),
      ok('search_places', 99),
      ok('solve_constraints', 100),
    ];
    show(fuelCafePlan(), { ...trace(), toolCalls });
    expect(texts('.wf-step-time')).toEqual([' 0.1 s']);
    expect(rows()[2]).toContain('0.1 s');
  });

  it('say what else can happen, and nothing about a tool that is not known', () => {
    const names = ['ask_user', 'cannot_plan', 'unknown_tool', 'toString'];
    show(fuelCafePlan(), { ...trace(), toolCalls: names.map((name) => ok(name, 5)) });
    expect(rows()).toEqual([
      'Asked which place you meant ok',
      'Stopped: no plan possible ok',
      'Another step ok',
      'Another step ok',
    ]);
  });

  it('show a failure and the recovery from it, as "maps fail once" leaves them', () => {
    const toolCalls = [
      ok('record_intent', 2),
      failed('search_places'),
      ok('search_places'),
      ok('solve_constraints', 1400),
    ];
    show(fuelCafePlan(), { ...trace(), toolCalls });
    expect(rows()).toEqual([
      'Read your request ok',
      'Searched for your destination Failed',
      'Found your destination Tried again ok 0.3 s',
      'Compared plans on real routes ok 1.4 s',
    ]);
    expect(texts('.wf-step-word')).toEqual([' Failed', ' Tried again']);
    expect(texts('.wf-step--failed')).toEqual(['Searched for your destination Failed']);
    expect(rule(css('styles/planning.css'), '.wf-step--failed')).toContain('--wf-warning-bg');
  });

  it('say when the second try failed too', () => {
    const toolCalls = [failed('search_places'), failed('search_places')];
    show(fuelCafePlan(), { ...trace(), toolCalls });
    expect(rows()[1]).toBe('Searched for your destination Tried again Failed');
  });

  it('call only the last search that worked the one that found it', () => {
    show(fuelCafePlan(), {
      ...trace(),
      toolCalls: [ok('search_places', 5), ok('search_places', 5)],
    });
    expect(rows()).toEqual(['Searched for your destination ok', 'Found your destination ok']);
  });

  it('call nothing a second try that ran beside the same call', () => {
    const toolCalls = [failed('search_places', 'duplicate_call'), ok('search_places')];
    show(fuelCafePlan(), { ...trace(), toolCalls });
    expect(texts('.wf-step-word')).toEqual([' Failed']);
  });
});

describe('the total', () => {
  const total = () => texts('.wf-counts')[1];
  it('has the time and the AI calls of the whole turn', () => {
    show(fuelCafePlan());
    expect(total()).toBe('4.2 s in total, 2 AI calls');
    show(fuelCafePlan(), { ...trace(), modelCalls: 1 });
    expect(total()).toBe('4.2 s in total, 1 AI call');
  });

  it('says that ranking again used no AI, and has no steps', () => {
    show(fuelCafePlan(), { ...trace(), ...RERANKED });
    expect(total()).toBe('Ranked again without AI');
    expect(counts()).toBe('4 plans compared, 3 checked on real routes, 1 chosen.');
    expect(document.querySelector('.wf-steps')).toBeNull();
  });

  it('is left out without a trace: only the counts are there', () => {
    render(<StepList answer={fuelCafePlan()} trace={undefined} />);
    expect(texts('.wf-counts')).toHaveLength(1);
    expect(document.querySelector('.wf-steps')).toBeNull();
  });
});

describe('the technical details', () => {
  const details = () => document.querySelector<HTMLDetailsElement>('.wf-technical');
  const how = (answer: PlanAnswer) =>
    render(
      <HowWeChose
        answer={answer}
        source={answer.route.source}
        first="Fastest."
        why={answer.why}
        explanation={answer.explanation}
      />,
    );

  const REJECTED: PlanAnswer['rejected'] = [
    {
      label: 'Gas station C',
      name: 'Closed Fuels',
      category: 'fuel',
      reasons: ['closed_at_arrival'],
      explanation: 'closed when you would arrive',
    },
  ];

  it('are closed, and keep everything that is not short', () => {
    const answer = fuelCafePlan();
    how({ ...answer, rejected: REJECTED, notCompared: ['Gas station: and 2 more not compared.'] });
    expect(details()?.open).toBe(false);
    expect(details()?.querySelector('summary')?.textContent).toBe('Technical details');
    const inside = details()?.textContent ?? '';
    const shown = document.querySelector('.wf-how-short')?.textContent ?? '';
    for (const part of [
      answer.explanation,
      ...answer.why,
      'AI read your request',
      'Only real places from Google',
      '4 combinations compared',
      "Best 3 checked with Google's traffic-aware routing",
      'In the whole turn: 7 requests to Google Maps, with 2 searches for stops and 3 routes.',
      "Step times leave out the model's own time, and some work runs at the same time, so they don't add up to the total.",
      'Not chosen (1)',
      'closed when you would arrive',
      'Gas station: and 2 more not compared.',
      'Trace: 4.2 s, model calls: 2, tool calls: 3',
      'observed usage about $0.0216',
      'Timing and ranking are calculated, not guessed by AI.',
    ]) {
      expect(inside.split(part), part).toHaveLength(2);
      expect(shown).not.toContain(part);
    }
    expect(inside).not.toContain('Under the hood');
  });

  it('count as read by the AI only what the request asks for', () => {
    const saved: ConstraintSummary = {
      kind: 'fuel_type',
      strength: 'must',
      status: 'satisfied',
      label: 'Fuel: diesel',
      preference: 'fuel_type',
    };
    const check: ConstraintSummary = {
      kind: 'opening_hours',
      strength: 'always',
      status: 'satisfied',
      label: 'Stops open',
    };
    const gas: ConstraintSummary = {
      kind: 'stop',
      strength: 'must',
      status: 'satisfied',
      label: 'Gas station stop',
    };
    const wish: ConstraintSummary = {
      kind: 'budget',
      strength: 'unsupported',
      status: 'not_applied',
      label: 'Budget',
    };
    const line = () => texts('.wf-technical li').filter((item) => item?.startsWith('AI read'));
    const planWith = (constraintSummary: ConstraintSummary[]) =>
      how({ ...fuelCafePlan(), constraintSummary });

    planWith([gas, saved, check]);
    expect(line()).toEqual(['AI read your request: 1 requirement']);
    cleanup();
    // Asked for, even though the app cannot apply it.
    planWith([gas, wish, saved, check]);
    expect(line()).toEqual(['AI read your request: 2 requirements']);
    cleanup();
    planWith([saved]);
    expect(line()).toEqual(['AI read your request: no requirements']);
    cleanup();

    const noPlan = noFeasiblePlan();
    const constraintSummary = [...noPlan.constraintSummary, saved, check];
    render(<HowWeChose answer={{ ...noPlan, constraintSummary }} />);
    expect(line()).toEqual(['AI read your request: 1 requirement']);
  });

  it('leave out calls that were not made, and the note when there are no steps', () => {
    const answer = fuelCafePlan();
    const mapsCalls = { ...trace().mapsCalls, requests: 1, stopSearches: 0, routes: 1 };
    how({ ...answer, trace: { ...trace(), ...RERANKED, mapsCalls } });
    expect(details()?.textContent).toContain(
      'In the whole turn: 1 request to Google Maps, with 1 route.',
    );
    expect(details()?.textContent).not.toContain('Step times');
    how({ ...answer, trace: { ...trace(), mapsCalls: { ...mapsCalls, requests: 0, routes: 0 } } });
    expect(details()?.textContent).toContain('In the whole turn: no requests to Google Maps.');
  });
});

describe('on the page', () => {
  async function start(answer: Solved) {
    planningApi(answer);
    mountApp();
    await pickStart();
    await plan('to the mall');
    return document.querySelector<HTMLDetailsElement>('.wf-how');
  }

  it.each([
    ['a plan', winnerWithAlternatives, 'fastest of the 3 plans shown'],
    ['no plan fits', noFeasiblePlan, null],
  ])('is the last thing, once and closed, and opens in place: %s', async (_, answer, why) => {
    const how = await start(answer());
    expect(document.querySelectorAll('.wf-how')).toHaveLength(1);
    expect(how?.matches('.wf-plan-end > :last-child')).toBe(true);
    expect(how?.open).toBe(false);
    act(() => how?.querySelector('summary')?.click());
    expect(how?.open).toBe(true);
    expect(rows()).toHaveLength(3);
    expect(document.querySelector<HTMLDetailsElement>('.wf-technical')?.open).toBe(false);
    // Where no plan fits the page has the reason already.
    const first = document.querySelector('.wf-how-first')?.textContent ?? null;
    if (why === null) expect(first).toBeNull();
    else expect(first).toContain(why);
  });

  it('has no replay: people saw the planning live', async () => {
    await start(winnerWithAlternatives());
    expect(hasButton('Replay')).toBe(false);
    expect(document.body.textContent).not.toContain('Watch how it planned');
  });
});
