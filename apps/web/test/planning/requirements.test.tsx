// @vitest-environment jsdom
// [UX-04] The requirements on Plans: what is not met or not known stands with the warnings, and the
// others are one line at the end. Review keeps every chip.
import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import type { PlanVariant } from '@wayfinder/shared';
import { NoPlanView } from '../../src/planning/NoPlanView';
import { PlansView } from '../../src/planning/PlansView';
import { ReviewView } from '../../src/planning/ReviewView';
import type { ShownPlan, Solved } from '../../src/planning/types';
import { fuelCafePlan, noFeasiblePlan, uncertainPlan } from '../fixtures/increment2';
import { cleanup, render } from '../ui/helpers';

afterEach(cleanup);

const none = () => undefined;
const plans = (answer: Solved, plan?: ShownPlan) =>
  render(
    <PlansView
      answer={answer}
      plan={plan ?? { variant: answer as PlanVariant, kind: 'winner', label: 'Fastest' }}
    />,
  );
const lines = () => [...document.querySelectorAll<HTMLButtonElement>('.wf-met-line')];
const chips = (within: ParentNode = document) =>
  [...within.querySelectorAll('.wf-requirement')].map((c) => c.textContent);
/** Without a press: not in the closed line at the end, nor in "How we chose". */
const visibleChips = () =>
  [...document.querySelectorAll('.wf-requirement')].filter((c) => !c.closest('[hidden], details'));
const inHow = () => chips(document.querySelector('.wf-how') ?? undefined);
const MET = [
  'Gas station stop (required): Met',
  'Coffee stop (required): Met',
  'Stops open (always checked): Met',
];

const CLOSED = {
  kind: 'destination_hours',
  strength: 'always',
  status: 'not_satisfied',
  label: 'Destination open at your arrival',
  note: 'It appears to be closed then. This did not affect the ranking.',
} as const;
/** Under the numbers: the warnings and the short lines. */
const above = () =>
  [...document.querySelectorAll('.wf-plan-summary .wf-plan-notices > *')].map((l) => l.textContent);

it('sums up a plan that meets everything, in one line at the end', () => {
  plans(fuelCafePlan());
  expect(lines().map((l) => l.textContent)).toEqual(['Your 2 requirements are met']);
  for (const line of lines()) expect(line.closest('.wf-plan-end')).not.toBeNull();
  expect(visibleChips()).toHaveLength(0);
  expect(above()).toEqual([]);
  expect(chips()).toEqual(MET);
});

it('opens the chips of the line, and the automatic checks with them', () => {
  plans(fuelCafePlan());
  const [line] = lines();
  const panel = document.getElementById(line?.getAttribute('aria-controls') ?? '');
  expect(line?.getAttribute('aria-expanded')).toBe('false');
  expect(panel?.hidden).toBe(true);
  act(() => line?.click());
  expect(line?.getAttribute('aria-expanded')).toBe('true');
  expect(panel?.hidden).toBe(false);
  expect(panel && chips(panel)).toEqual(MET);
  expect(panel?.textContent).toContain('1 automatic check passed');
  act(() => line?.click());
  expect(visibleChips()).toHaveLength(0);
});

it('leaves out a line with nothing to count', () => {
  const answer = fuelCafePlan();
  const [must, , always] = answer.constraintSummary;
  plans({ ...answer, constraintSummary: [always!] });
  expect(lines().map((l) => l.textContent)).toEqual(['1 automatic check passed']);
  plans({ ...answer, constraintSummary: [must!] });
  expect(lines().map((l) => l.textContent)).toEqual(['Your requirement is met']);
  plans({ ...answer, constraintSummary: [] });
  expect(lines()).toHaveLength(0);
});

it('has what is not met with the warnings, without a click, and the others at the end', () => {
  const answer = fuelCafePlan();
  const late = {
    kind: 'stop',
    strength: 'must',
    status: 'not_satisfied',
    label: 'Pharmacy',
  } as const;
  answer.constraintSummary.push(CLOSED, late);
  plans(answer);
  expect(above()).toEqual([
    'The destination appears to be closed at your arrival time.',
    'Pharmacy: not met',
  ]);
  expect(visibleChips()).toHaveLength(0);
  expect(inHow()).toEqual([
    'Destination open at your arrival (always checked): Not met',
    'Pharmacy (required): Not met',
  ]);
  expect(document.querySelector('.wf-how .wf-requirement-note')?.textContent).toContain(
    'It appears to be closed',
  );
  expect(lines().map((l) => l.textContent)).toEqual(['2 of your 3 requirements are met']);
});

it('shows every warning, note and open requirement without a click, and says none twice', () => {
  const answer = uncertainPlan();
  const [warning] = answer.warnings;
  plans({ ...answer, notes: ['This is a long drive.'], note: 'Found again.' });
  const card = document.querySelector('.wf-plan-summary')!;
  expect(card.querySelector('details, [hidden], button')).toBeNull();
  for (const said of [
    warning!,
    'This is a long drive.',
    'Found again.',
    'Not reported for: Stop 1.',
  ])
    expect(card.textContent.split(said), said).toHaveLength(2);
  // The hours are in the warning, so there is no second line for them.
  expect(above()).toHaveLength(4);
  expect(above()).toContain('Wheelchair-accessible entrance. Not reported for: Stop 1.');
  expect(inHow()).toEqual([
    'Stops open for the whole visit (always checked): Unknown',
    'Wheelchair-accessible entrance (preferred): Unknown',
  ]);
  for (const line of card.querySelectorAll('.wf-plan-notices > *')) {
    expect(line.querySelector('.wf-icon')).not.toBeNull();
  }
});

it('says what stands in the way once when no plan fits, and an opened option is a plan', () => {
  const answer = noFeasiblePlan();
  plans(answer, { variant: answer.options[0]!, kind: 'option', label: 'Arrive at 3:12 PM' });
  expect(lines()).toHaveLength(1);
  const budget = {
    kind: 'budget',
    strength: 'unsupported',
    status: 'not_applied',
    label: 'Budget',
  } as const;
  const constraintSummary = [
    ...answer.constraintSummary,
    ...fuelCafePlan().constraintSummary,
    budget,
  ];
  render(<NoPlanView answer={{ ...answer, constraintSummary }} onOpen={none} />);
  // Once in what is seen: the deadline is in the headline alone.
  const seen = [...document.querySelectorAll('.wf-plans > :not(.wf-plan-end)')]
    .map(({ textContent }) => textContent)
    .join(' ');
  expect(seen.split('3:10 PM')).toHaveLength(2);
  expect(seen).toContain('Budget: not applied');
  expect(visibleChips()).toHaveLength(0);
  expect(inHow()).toEqual([
    'Arrive by 3:10 PM NT (required): Not met',
    ...MET,
    'Budget (not supported): Not applied',
  ]);
});

it.each([
  // Without "Stops open", which each stop says for itself.
  ['met', fuelCafePlan, 2],
  ['uncertain', uncertainPlan, 2],
])('keeps the full checklist on Review when the plan is %s', (_, plan, checks) => {
  const variant = plan();
  render(<ReviewView variant={variant} timeZone={variant.timeZone} notes={[]} />);
  expect(lines()).toHaveLength(0);
  expect(document.querySelectorAll('[aria-label="What was checked"] > li')).toHaveLength(checks);
});

it('keeps what was not verified on Review when no warning says it', () => {
  const variant = { ...uncertainPlan(), warnings: [] };
  render(<ReviewView variant={variant} timeZone={variant.timeZone} notes={[]} />);
  expect(document.querySelector('.wf-review-end')?.textContent).toContain(
    'Opening hours not verified for Stop 1.',
  );
});
