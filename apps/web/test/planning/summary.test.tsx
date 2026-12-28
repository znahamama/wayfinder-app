// @vitest-environment jsdom
// [UX-05] The summary card in its order, every fact on screen without a tap, and the explanation in
// "How we chose" on Plans. Review says the same, with what there is to know in a list of its own.
import { afterEach, describe, expect, it } from 'vitest';
import type { PlanVariant } from '@wayfinder/shared';
import { PlansView } from '../../src/planning/PlansView';
import { ReviewView } from '../../src/planning/ReviewView';
import type { PlanAnswer, ShownPlan, Solved } from '../../src/planning/types';
import { fuelCafePlan, noFeasiblePlan, winnerWithAlternatives } from '../fixtures/increment2';
import { cleanup, render } from '../ui/helpers';

afterEach(cleanup);

const WARNING = 'Opening hours not verified for Stop 1.';
const LONG_DRIVE = 'This is a long drive: 690 km, 7 h 12 min. Check that it is the right place.';
const VARIANT_NOTE = 'Found by computing the route again.';
const ALL_REQUIRED = 'All your stops are required, so this matches Fastest.';
const SOURCE = "Checked with Google's traffic-aware routing";

/** Everything the summary can say at once. */
const full = (): PlanAnswer => ({
  ...fuelCafePlan(),
  objective: 'fewest_stops',
  deadline: {
    localTime: '16:12',
    display: '4:12 PM NT today',
    status: 'on_time',
    marginMinutes: 16,
  },
  warnings: [WARNING],
  notes: [LONG_DRIVE],
  note: VARIANT_NOTE,
});
const plans = (answer: Solved, plan?: ShownPlan) =>
  render(
    <PlansView
      answer={answer}
      plan={plan ?? { variant: answer as PlanVariant, kind: 'winner', label: 'Fastest' }}
    />,
  );
const review = (answer: PlanAnswer) =>
  render(
    <ReviewView
      variant={answer}
      timeZone={answer.timeZone}
      notes={answer.notes}
      allStopsRequired
    />,
  );
const card = () => {
  const found = document.querySelector('.wf-plan-summary');
  if (!found) throw new Error('no summary');
  return found;
};
/** Each line of the card, in order. */
const rows = () =>
  [...card().children].flatMap((child) =>
    child.classList.contains('wf-plan-notices')
      ? [...child.children].map((line) => line.textContent)
      : [child.textContent],
  );
const ROWS = [
  'Whole trip26 minArrive 3:56 PM NT',
  '9 min driving + 17 min at the stops · 5.9 km',
  'On time 16 min to spare · by 4:12 PM NT',
];
const NOTICES = [WARNING, LONG_DRIVE, VARIANT_NOTE, ALL_REQUIRED];

describe('the summary card', () => {
  it('says everything in order on Plans, with nothing behind a tap', () => {
    plans(full());
    expect(rows()).toEqual([...ROWS, ...NOTICES]);
    expect(card().closest('details, [hidden]')).toBeNull();
    expect(card().querySelector('details, [hidden], button')).toBeNull();
    expect(card().querySelector('.wf-status-line--problem')?.textContent).toBe(WARNING);
  });

  it('says the same on Review, but for the explanation, which only repeats the numbers', () => {
    const answer = full();
    review(answer);
    expect(rows()).toEqual(ROWS);
    const know = document.querySelector('.wf-know');
    expect(card().nextElementSibling).toBe(know);
    expect([...(know?.children ?? [])].map((line) => line.textContent)).toEqual(NOTICES);
    expect(document.querySelector('.wf-review details, .wf-review [hidden]')).toBeNull();
    expect(document.body.textContent).not.toContain(answer.explanation);
  });

  it.each([
    ['late', -4, 'Late 4 min over · by 4:12 PM NT'],
    ['at_risk', 2, 'At risk 2 min to spare · by 4:12 PM NT'],
    ['deadline_passed', -20, 'Deadline passed by 4:12 PM NT'],
    ['unresolvable_time', null, 'Not checked by 4:12 PM NT'],
  ] as const)('puts the margin beside the status %s', (status, marginMinutes, wording) => {
    const answer = full();
    plans({ ...answer, deadline: { ...answer.deadline!, status, marginMinutes } });
    expect(card().querySelector('.wf-deadline')?.textContent).toBe(wording);
    expect(rows().slice(0, 2)).toEqual(ROWS.slice(0, 2));
  });

  it('[second review, M6] names the deadline of the user when an option arrives later', () => {
    const own =
      'Your deadline was 3:10 PM NT today. This plan arrives later, with no time to spare.';
    const answer = full();
    const deadline = {
      ...{ localTime: '15:56', display: '3:56 PM NT today', askedFor: '3:10 PM NT today' },
      ...{ status: 'at_risk' as const, marginMinutes: 0 },
    };
    plans(noFeasiblePlan(), {
      variant: { ...noFeasiblePlan().options[0]!, deadline },
      ...{ kind: 'option', label: 'Arrive at 3:12 PM' },
    });
    expect(rows()[2]).toBe(own);
    expect(card().textContent).not.toMatch(/min to spare|At risk|· by/);
    cleanup();
    review({ ...answer, deadline });
    expect(rows().slice(0, 3)).toEqual([...ROWS.slice(0, 2), own]);
  });

  it('has no deadline line without a deadline', () => {
    plans(fuelCafePlan());
    expect(rows()).toEqual(ROWS.slice(0, 2));
  });

  it('does not say the driving twice without a stop: only the distance', () => {
    const answer = fuelCafePlan();
    const timing = { ...answer.timing, stopMinutes: 0 };
    plans({ ...answer, stops: answer.stops.slice(-1), timing });
    expect(rows()).toEqual(['Whole trip9 minArrive 3:56 PM NT', '5.9 km']);
  });

  it('says the parts so that they give the whole, over an hour and where both could round up', () => {
    const answer = fuelCafePlan();
    // 47 min 30 s of driving: rounded once, to 48.
    const timing = { ...answer.timing, drivingSeconds: 2850, stopMinutes: 17 };
    plans({ ...answer, timing });
    expect(rows()[0]).toContain('1 h 5 min');
    expect(rows()[1]).toContain('48 min driving + 17 min at the stops');
  });

  it('says the day of the deadline when the plan arrives on another one', () => {
    const answer = full();
    const timing = { ...answer.timing, arrivalIso: '2026-12-20T04:00:00.000Z' };
    const deadline = { ...answer.deadline!, status: 'late' as const, marginMinutes: -500 };
    plans({ ...answer, timing, deadline });
    expect(rows()[0]).toContain('Arrive Sun 12:30 AM NT');
    expect(rows()[2]).toBe('Late 8 h 20 min over · by 4:12 PM NT today');
  });
});

describe('where the times come from', () => {
  it('is said at the end of the page, right before "How we chose", without a tap', () => {
    plans(full());
    const source = document.querySelector('.wf-source');
    expect(source?.textContent).toBe(SOURCE);
    expect(source?.closest('details, [hidden]')).toBeNull();
    expect(source?.nextElementSibling?.matches('.wf-how')).toBe(true);
    expect(card().textContent).not.toContain(SOURCE);
  });

  it('is said at the end of Review too', () => {
    review(full());
    expect(document.querySelector('.wf-review')?.lastElementChild?.textContent).toContain(SOURCE);
  });
});

it('has the same small head above the minutes on Plans and on Review', () => {
  const head = () => [
    document.querySelector('.wf-trip-title')?.textContent,
    document.querySelector('.wf-trip-aside')?.textContent,
    card().previousElementSibling?.contains(document.querySelector('.wf-trip-title')),
  ];
  plans(full());
  const title = 'Your trip to Place name from Google: Avalon Mall';
  expect(head()).toEqual([title, 'Leaving now', true]);
  cleanup();
  review(full());
  expect(head()).toEqual([title, 'Review your trip', true]);
});

describe('the explanation on Plans', () => {
  it('is the first item of the technical details for the winner, verbatim', () => {
    const answer = full();
    plans(answer);
    expect(document.querySelector('.wf-how-facts li')?.textContent).toBe(answer.explanation);
    expect(document.body.textContent.split(answer.explanation)).toHaveLength(2);
    expect(card().textContent).not.toContain(answer.explanation);
  });

  it('is absent for an alternative and for an option', () => {
    const answer = winnerWithAlternatives();
    plans(answer, { variant: answer.alternatives[0]!, kind: 'alternative', label: 'Option 2' });
    expect(document.body.textContent).not.toContain(answer.explanation);
    const noPlan = noFeasiblePlan();
    plans(noPlan, { variant: noPlan.options[0]!, kind: 'option', label: 'Arrive at 3:12 PM' });
    expect(document.querySelector('.wf-how-facts li')?.textContent).toMatch(
      /^AI read your request/,
    );
  });
});

it('marks every estimated stop time, without a tap', () => {
  plans(fuelCafePlan());
  const meta = [...document.querySelectorAll('.wf-stop-meta')];
  expect(meta.map((m) => m.textContent)).toEqual([
    'Gas station · 7 min stop (app estimate)',
    'Coffee · 10 min stop (app estimate)',
    'Destination',
  ]);
  for (const line of meta) expect(line.closest('details, [hidden]')).toBeNull();
});

it('says the street of each place in the quiet line of its card, up to the first comma', () => {
  const answer = full();
  const stops = answer.stops.map((stop, i) => ({
    ...stop,
    shortAddress: `${i + 1} Water St, St. John's, NL`,
  }));
  plans({ ...answer, stops });
  const cards = [...document.querySelectorAll('.wf-stop-card')];
  expect(cards).toHaveLength(3);
  cards.forEach((one, i) => {
    expect(one.textContent).toContain(`${i + 1} Water St`);
    expect(one.textContent).not.toContain("St. John's");
  });
  expect(cards[0]?.textContent).toMatch(/Gas station · 1 Water St · \d+ min/);
});
