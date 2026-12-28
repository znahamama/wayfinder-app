// @vitest-environment jsdom
// The result of the solver as people use it: switch the objective, choose one of several plans,
// review it and confirm it.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlanTurnResponse, type PlanVariant } from '@wayfinder/shared';
import { OUTCOME_UNKNOWN } from '../src/askState';
import { SolvedFlow, type SolvedRanking } from '../src/planning/SolvedFlow';
import { trace } from './fixtures/increment2';

// B1 fields (increment 2), not used by these tests.
const AT_STOP = {
  arrivalIso: '2026-12-19T19:30:00.000Z',
  leaveIso: '2026-12-19T19:37:00.000Z',
  hours: 'open_for_visit',
} as const;
const AT_END = { arrivalIso: '2026-12-19T19:41:00.000Z', hours: 'open_at_arrival' } as const;

type Plan = Extract<PlanTurnResponse, { kind: 'plan' }>;
type Infeasible = Extract<PlanTurnResponse, { kind: 'no_feasible_plan' }>;

const timeZone = 'America/St_Johns';
const CHIPS = [
  { kind: 'stop', strength: 'must', status: 'satisfied', label: 'Gas station stop' },
  {
    kind: 'budget',
    strength: 'unsupported',
    status: 'not_applied',
    label: 'Budget',
    note: 'Budget is not supported yet, so it was not applied.',
  },
] as const;
const variant = (id: string, name: string): PlanVariant => ({
  proposalId: `5d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1${id}`,
  planDigest: 'a'.repeat(64),
  expiresAt: '2026-12-19T19:42:00.000Z',
  stops: [
    { ref: `s${id}`, name, category: 'fuel', stopMinutes: 7, ...AT_STOP },
    { ref: 'd', name: 'Puffin Plaza', ...AT_END },
  ],
  route: {
    routeRef: 'r',
    distanceMeters: 2000,
    durationSeconds: 420,
    etaIso: '2026-12-19T19:34:00.000Z',
    legs: [{ distanceMeters: 2000, durationSeconds: 420 }],
    waypoints: [],
    encodedPolyline: 'x',
    computedAtIso: '2026-12-19T19:27:00.000Z',
    source: 'google_routes_traffic_aware',
    timeZone,
  },
  timing: {
    departIso: '2026-12-19T19:27:00.000Z',
    drivingSeconds: 420,
    stopMinutes: 7,
    arrivalIso: '2026-12-19T19:41:00.000Z',
  },
  constraintSummary: [...CHIPS],
  warnings: [],
});
const report = {
  solveId: 'sv_1',
  objective: 'fastest',
  rejected: [
    {
      label: 'Gas station C',
      name: 'Closed Fuels',
      category: 'fuel',
      reasons: ['closed_at_arrival'],
      explanation: 'closed when you would arrive',
    },
  ],
  notes: [],
  counts: { evaluated: 18, verified: 3 },
  calls: { searches: 1, matrixElements: 16, routes: 4 },
  timeZone,
  trace: trace(),
} satisfies Partial<Plan>;
// Parsed with the shared schema, so the fixtures cannot drift from the contract.
const plan = PlanTurnResponse.parse({
  ...report,
  ...variant('1', 'First Fuels'),
  kind: 'plan',
  explanation: 'Estimated arrival is 4:11 PM NT.',
  why: ['It ranks first for "Fastest".'],
  alternatives: [
    {
      ...variant('2', 'Second Fuels'),
      totalMinutesDifference: 3,
      distanceMetersDifference: 500,
      summary: '3 minutes longer and 0.5 km farther',
    },
  ],
  allStopsRequired: true,
}) as Plan;
const infeasible = PlanTurnResponse.parse({
  ...report,
  kind: 'no_feasible_plan',
  constraintSummary: [
    { kind: 'stop', strength: 'must', status: 'not_applied', label: 'Coffee stop' },
    ...CHIPS,
  ],
  message: 'None of the 18 plans evaluated (3 verified) meets every requirement.',
  binding: ['Arrive by 4:00 PM NT today'],
  options: [
    { ...variant('3', 'First Fuels'), change: 'relax_deadline', summary: 'Arrive by 4:12 PM.' },
    { ...variant('4', 'Near Fuels'), change: 'drop_stop', summary: 'Leave out the optional stop.' },
  ],
}) as Infeasible;

let root: Root;
const rerank = vi.fn();
const ranking = (extra: Partial<SolvedRanking> = {}): SolvedRanking => ({
  rerank,
  reranking: false,
  rerankProblem: null,
  retryRerank: null,
  rerankStale: false,
  rankedAgain: false,
  ...extra,
});
const text = () => document.body.textContent;
const show = (node: React.ReactNode) => act(() => root.render(node));
const flow = (answer: Plan | Infeasible, extra?: Partial<SolvedRanking>) => (
  <SolvedFlow
    answer={answer}
    ranking={ranking(extra)}
    onEdit={() => undefined}
    onPlanAgain={() => undefined}
    onLeavePlans={() => undefined}
    onOpenHistory={() => undefined}
    announce={() => undefined}
  />
);
const showPlan = (shown: Plan = plan, extra?: Partial<SolvedRanking>) => show(flow(shown, extra));
const buttons = (label: string) =>
  [...document.querySelectorAll('button')].filter((b) => b.textContent === label);
const press = (label: string, nth = 0) =>
  act(async () => {
    buttons(label)[nth]?.click();
    await new Promise((done) => setTimeout(done, 0));
  });
/** The path of the confirm call: the first call of a file is the session bootstrap. */
const confirmPath = () =>
  vi
    .mocked(fetch)
    .mock.calls.map(([path]) => path as string)
    .find((path) => path.endsWith('/confirm'));
const radios = () => [...document.querySelectorAll('[role=radio]')];
const selectPlan = (nth: number) =>
  act(() => (radios()[nth] as HTMLButtonElement | undefined)?.click());

beforeEach(() => {
  rerank.mockClear();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const saved = {
    tripId: '7d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f',
    revision: 1,
    status: 'confirmed',
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(Response.json(saved))),
  );
  const container = document.createElement('div');
  document.body.replaceChildren(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

describe('a stop that was not in the request', () => {
  const note = 'You did not mention a gas station. Check this stop before you confirm.';

  it('shows the note of the stored proposal on Review, and marks the stop', async () => {
    // The plan has no warning at all, so the note can come from the proposal only.
    const [stop, destination] = plan.stops;
    if (!stop || !destination) throw new Error('no stops');
    showPlan({
      ...plan,
      stops: [{ ...stop, notInRequest: true }, destination],
      warnings: [],
      checkBeforeConfirm: [note],
    });
    const marks = () =>
      [...document.querySelectorAll('li')].filter((item) =>
        item.textContent.includes('Not in your request'),
      );
    expect(marks()).toHaveLength(1);
    expect(marks()[0]?.textContent).toContain('First Fuels');
    await press('Review trip');
    const notices = [...document.querySelectorAll('.wf-know-warning')].filter(
      ({ textContent }) => textContent === note,
    );
    expect(notices).toHaveLength(1);
    expect(text()?.split(note)).toHaveLength(2);
    expect(buttons('Confirm and start')).toHaveLength(1);
    expect(marks()).toHaveLength(1);
    expect(marks()[0]?.textContent).toContain('First Fuels');
  });
});

describe('what the request asks for and the plan does not have', () => {
  const missing = 'You mentioned a pharmacy, but this plan has no pharmacy stop.';
  const unchecked = 'Not checked: quiet.';
  const lacks = { warnings: [missing], checkBeforeConfirm: [missing] };
  /** The lines among the notices of the plan, then on Review the amber boxes and the quiet lines. */
  const lines = (note: string) =>
    ['.wf-plan-notices > *', '.wf-know-warning', '.wf-know .wf-status-line--note'].map(
      (where) =>
        [...document.querySelectorAll(where)].filter(({ textContent }) =>
          textContent.includes(note),
        ).length,
    );

  it('is said on Plans, and once on Review', async () => {
    showPlan({ ...plan, ...lacks, notes: [unchecked] });
    expect([lines(missing), lines(unchecked)]).toEqual([
      [1, 0, 0],
      [1, 0, 0],
    ]);
    await press('Review trip');
    expect([lines(missing), lines(unchecked)]).toEqual([
      [0, 1, 0],
      [0, 0, 1],
    ]);
  });

  it('is said when no plan fits, and once on the Review of an option', async () => {
    const options = infeasible.options.map((option) => ({ ...option, ...lacks }));
    show(flow({ ...infeasible, options, notes: [missing, unchecked] }));
    expect([lines(missing), lines(unchecked)]).toEqual([
      [1, 0, 0],
      [1, 0, 0],
    ]);
    await act(async () => {
      document.querySelector<HTMLButtonElement>('.wf-option-open')?.click();
      await new Promise((done) => setTimeout(done, 0));
    });
    if (buttons('Review trip').length > 0) await press('Review trip');
    expect(text()).toContain('Review your trip');
    expect([lines(missing), lines(unchecked)]).toEqual([
      [0, 1, 0],
      [0, 0, 1],
    ]);
  });
});

it('explains the plan, the others, and what was not chosen', () => {
  showPlan();
  for (const part of [
    'Gas station stop (required): Met',
    'Budget is not supported yet, so it was not applied.', // with the notices
    'Budget (not supported): Not applied', // in "How we chose"
    'How we chose',
    'Gas station C: closed when you would arrive',
    '18 combinations compared',
    'Best 3 checked with',
    'Timing and ranking are calculated, not guessed by AI.',
  ]) {
    expect(text()).toContain(part);
  }
  expect(radios()).toHaveLength(2);
  selectPlan(1);
  expect(text()).toContain('3 minutes longer and 0.5 km farther');
});

it('asks for another ranking when the objective changes', () => {
  showPlan();
  const select = document.querySelector('select');
  expect([...(select?.options ?? [])].map((option) => option.text)).toEqual([
    'Fastest first',
    'Shortest first (fuel-use proxy)',
    'Accessible first',
    'Fewest stops first',
  ]);
  act(() => {
    if (select) select.value = 'accessible_first';
    select?.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(rerank).toHaveBeenCalledWith('sv_1', 'accessible_first');
});

it('says that it ranks again, with the plans still there and the select still in use', () => {
  showPlan();
  const select = document.querySelector<HTMLSelectElement>('.wf-optimize select');
  act(() => select?.focus());
  const plans = radios().map((r) => r.textContent);
  showPlan(plan, { reranking: true });
  expect(document.querySelector('.wf-optimize [role=status]')?.textContent).toMatch(/Ranking/);
  expect(document.activeElement).toBe(select);
  expect(select?.disabled).toBe(false);
  expect(select?.getAttribute('aria-busy')).toBe('true');
  expect(radios().map((r) => r.textContent)).toEqual(plans);
  expect(buttons('Review trip')).toHaveLength(1);
  // Another choice waits: two rankings at once would race.
  rerank.mockClear();
  act(() => {
    if (select) select.value = 'accessible_first';
    select?.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(rerank).not.toHaveBeenCalled();
});

it('keeps the plan and its button when ranking again fails', () => {
  const problem = 'The order has not changed. Too many requests. Try again in 12 minutes.';
  showPlan(plan, { rerankProblem: problem, rerankDetails: 'None of the 3 plans fits.' });
  expect(document.querySelector('.wf-banner-text')?.textContent).toBe(problem);
  expect(document.querySelector('.wf-how')?.textContent).toContain('None of the 3 plans fits.');
  expect(text()).toContain('First Fuels');
  expect(buttons('Review trip')[0]?.disabled).toBe(false);
});

it('claims nothing about the plans when the outcome of ranking again is not known', () => {
  showPlan(plan, { rerankProblem: OUTCOME_UNKNOWN, retryRerank: vi.fn() });
  expect(document.querySelector('[role=status] .wf-banner-text')?.textContent).toBe(
    'The new ranking may or may not have been saved. If Confirm fails, plan again.',
  );
});

it('names the times that were not used, with and without a plan', () => {
  const notes = ["A time in your request wasn't used: '30 minutes'"];
  showPlan({ ...plan, notes });
  expect(text()).toContain(notes[0]);
  show(flow({ ...infeasible, notes }));
  expect(text()).toContain(notes[0]);
});

it('says that a time of leaving was not used, on Plans and on Review', async () => {
  const notes = ["9 PM wasn't used: the app can only plan for leaving now."];
  showPlan({ ...plan, notes });
  const line = [...document.querySelectorAll('*')].find((one) => one.textContent === notes[0]);
  expect(line?.closest('details')).toBeNull(); // nothing has to be opened
  await press('Review trip');
  expect(text()).toContain(notes[0]);
});

it('shows a deadline it could not read as unused, on Plans and on Review, never as met', async () => {
  const notes = ["A time in your request wasn't used: 'half four'"];
  showPlan({ ...plan, notes });
  const plans = text();
  expect(plans).toContain(notes[0]);
  await press('Review trip');
  const review = text();
  expect(buttons('Confirm and start')).toHaveLength(1); // this is Review
  expect(review).toContain(notes[0]);
  for (const shown of [plans, review]) expect(shown).not.toMatch(/deadline|on time|arrive by/i);
});

it('offers to try a ranking again that could not be checked', () => {
  const retryRerank = vi.fn();
  showPlan(plan, { rerankProblem: 'The new ranking could not be checked.', retryRerank });
  expect(buttons('Review trip')[0]?.disabled).toBe(false); // the old plans can still be confirmed
  act(() => buttons('Retry')[0]?.click());
  expect(retryRerank).toHaveBeenCalledOnce();
  showPlan(plan, { rerankProblem: 'Times are out of date. Plan again to recheck.' });
  expect(text()).not.toContain('Retry');
});

it('[F14] shows what a plan does not meet with that plan, before its button', async () => {
  const [first] = plan.alternatives;
  if (!first) throw new Error('no alternative');
  const closed = 'The destination appears to be closed at your arrival time.';
  const hours = 'Opening hours not verified for Stop 1.';
  const label = 'Stops open for the whole visit';
  const other = {
    ...first,
    note: 'Found when rechecking a nearer place.',
    warnings: [closed],
    constraintSummary: [
      { kind: 'opening_hours', strength: 'always', status: 'unknown', label, note: hours } as const,
    ],
  };
  showPlan({ ...plan, alternatives: [other] });
  const parts = [closed, hours, `${label} (always checked): Unknown`, other.note];
  for (const part of parts) expect(text()).not.toContain(part); // not on the winner
  selectPlan(1);
  for (const part of parts) expect(text()?.split(part)).toHaveLength(2);
  await press('Review trip');
  const shown = text() ?? '';
  const button = shown.indexOf('Confirm and start');
  for (const part of parts) {
    expect(shown).toContain(part);
    expect(shown.indexOf(part)).toBeLessThan(button);
    expect(shown.split(part)).toHaveLength(2);
  }
});

it('says when fewest stops cannot differ from fastest', () => {
  const note = 'All your stops are required, so this matches Fastest.';
  showPlan({ ...plan, objective: 'fewest_stops' });
  expect(text()).toContain(note);
  showPlan({ ...plan, objective: 'fewest_stops', allStopsRequired: false });
  expect(text()).not.toContain(note);
});

it('offers nothing else once one of the plans is saved', async () => {
  showPlan();
  selectPlan(1);
  await press('Review trip');
  await press('Save for later');
  expect(confirmPath()).toContain(plan.alternatives[0]?.proposalId);
  expect(text()).toContain('Trip saved');
  expect(buttons('Confirm and start')).toHaveLength(0);
  expect(buttons('Review trip')).toHaveLength(0);
  expect(document.querySelector('select')).toBeNull();
});

it('shows what could not be met, and confirms an option', async () => {
  show(flow(infeasible));
  expect(text()).toContain('None of the 18 plans evaluated (3 verified)');
  expect(text()).toContain('Arrive by 4:00 PM NT today');
  // Requirements without a plan to judge them by are not the same as ignored wishes.
  expect(text()).toContain('Coffee stop (required): Not judged');
  expect(text()).toContain('Budget (not supported): Not applied');
  expect(text()).toContain('Arrive at 4:11 PM'); // the arrival computed for the option
  expect(buttons('See this plan')).toHaveLength(2);
  await press('See this plan', 0);
  await press('Review trip');
  await press('Save for later');
  expect(confirmPath()).toContain(infeasible.options[0]?.proposalId);
  expect(buttons('Confirm and start')).toHaveLength(0);
});

it('ends a list that was cut with how many more were not compared, with and without a plan', () => {
  const notCompared = ['Gas station: and 3 more not compared, because three others came first.'];
  showPlan({ ...plan, notCompared });
  expect(text()).toContain(notCompared[0]);
  show(flow({ ...infeasible, notCompared }));
  expect(text()).toContain(notCompared[0]);
});
