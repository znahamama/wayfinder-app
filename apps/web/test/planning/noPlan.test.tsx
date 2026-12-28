// @vitest-environment jsdom
// No plan fits: what is wrong, the one fact that matters, and what the user can do. Nothing twice.
// How it was checked is in "How we chose", word for word.
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NoPlanView } from '../../src/planning/NoPlanView';
import { STATUS, STRENGTH } from '../../src/planning/RequirementLines';
import { noPlanReason } from '../../src/lib/noPlan';
import { DEADLINE, NO_PLAN_CASES, option, stopLine } from '../fixtures/noPlan';
import { cleanup, render } from '../ui/helpers';

afterEach(cleanup);

const none = () => undefined;
const all = (selector: string, within: ParentNode = document) =>
  [...within.querySelectorAll(selector)].map(({ textContent }) => textContent);
/** What is seen without a press on "How we chose". */
const seen = () => all('.wf-plans > :not(.wf-plan-end), .wf-action-group').join('\n');
const how = () => document.querySelector('.wf-how')?.textContent ?? '';
const CASES = Object.entries(NO_PLAN_CASES).map(([name, one]) => ({ name, ...one }));

describe.each(CASES)('$name', ({ answer, headline, sentence, lines, options, change }) => {
  const show = () => render(<NoPlanView answer={answer} onOpen={none} onChangeRequest={none} />);

  it('has a headline and at most one sentence', () => {
    show();
    expect(all('h2')).toEqual([headline]);
    const [first, ...more] = all('.wf-no-plan > p');
    expect(first).toBe(sentence ?? change);
    expect(more).toEqual(sentence !== null && change ? [change] : []);
    expect(all('.wf-no-plan li')).toEqual(lines ?? []);
  });

  it('has its ways out right after that, or one button to change the request', () => {
    show();
    expect(all('.wf-option-title')).toEqual(options ?? []);
    expect(all('button').filter((b) => b === 'See this plan')).toHaveLength(options?.length ?? 0);
    expect(all('button').filter((b) => b === 'Change your request')).toHaveLength(options ? 0 : 1);
    if (options) {
      const reason = document.querySelector('.wf-no-plan');
      expect(reason?.nextElementSibling?.querySelectorAll('.wf-option')).toHaveLength(
        options.length,
      );
    }
  });

  it('says nothing twice', () => {
    show();
    const parts = all('h2, .wf-no-plan p, .wf-no-plan li, .wf-option-title, .wf-option-line');
    expect(new Set(parts).size).toBe(parts.length);
    // The deadline once, and each arrival in the reason and as the title of its option at most.
    expect(seen().split('3:40 PM').length).toBeLessThanOrEqual(2);
    for (const title of options ?? []) {
      const time = /\d+:\d\d [AP]M$/.exec(title)?.[0] ?? '';
      expect(seen().split(time).length).toBeLessThanOrEqual(3);
    }
  });

  it('keeps how it was checked for "How we chose", all of it', () => {
    show();
    expect(seen()).not.toMatch(
      /evaluated|verified|compared|Not judged|No plan was chosen|What stands in the way|Option:|At risk|Leaving now/,
    );
    expect(how()).toContain(answer.message);
    for (const text of answer.binding) expect(how()).toContain(text);
    if (answer.hint) expect(how()).toContain(answer.hint);
    for (const { summary } of answer.options) expect(how()).toContain(summary);
    for (const { label, strength, status, note } of answer.constraintSummary) {
      expect(how()).toContain(`${label} (${STRENGTH[strength]}): ${STATUS[status]}`);
      if (note) expect(how()).toContain(note);
    }
  });

  it('never says that there is no way at all', () => {
    show();
    expect(seen()).not.toMatch(/impossible|no way exists|there is no|cannot be done/i);
  });
});

describe('an option', () => {
  const later = NO_PLAN_CASES['a deadline, and arriving later works']!.answer;
  const both = NO_PLAN_CASES['a deadline, and leaving out a stop works too']!.answer;

  it('says in one short line what stays', () => {
    render(<NoPlanView answer={both} onOpen={none} />);
    const [skip, late] = all('.wf-option-line');
    expect(skip).toMatch(/^\d+ min · [\d.]+ k?m\. No stops on the way\.$/);
    expect(late).toMatch(/^\d+ min · [\d.]+ k?m\. Keeps the coffee stop\.$/);
  });

  it('opens with its button, which is named by the title', () => {
    const open = vi.fn();
    render(<NoPlanView answer={both} onOpen={open} />);
    const button = document.querySelectorAll<HTMLButtonElement>('.wf-option-open')[1];
    expect(
      document.getElementById(button?.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe('Arrive at 3:52 PM');
    act(() => button?.click());
    expect(open).toHaveBeenCalledWith(1);
  });

  it('says what is not known about it before it is chosen', () => {
    const hours = 'Opening hours not verified for Stop 1.';
    const unknown = option('relax_deadline', 22, ['coffee'], {
      warnings: [hours],
      constraintSummary: [
        stopLine('Coffee stop', { status: 'satisfied' }),
        {
          kind: 'opening_hours',
          strength: 'always',
          status: 'unknown',
          label: 'Stops open for the whole visit',
          note: hours,
        },
        {
          kind: 'accessibility',
          strength: 'prefer',
          status: 'unknown',
          label: 'Wheelchair-accessible entrance',
          note: 'Not reported for: Stop 1.',
        },
      ],
    });
    render(<NoPlanView answer={{ ...later, options: [unknown] }} onOpen={none} />);
    expect(all('.wf-option .wf-status-line')).toEqual([
      hours, // once, though a warning and a requirement have it
      'Wheelchair-accessible entrance. Not reported for: Stop 1.',
    ]);
    expect(seen()).not.toMatch(/closed/i); // not known is not closed
  });

  it('says that even without a stop nothing is earlier', () => {
    const left = option('relax_deadline', 14, [], {
      constraintSummary: [stopLine('Coffee stop', { strength: 'prefer', status: 'not_satisfied' })],
    });
    expect(noPlanReason({ ...later, options: [left] }).sentence).toBe(
      'Even without the coffee stop, the earliest we found is 3:44 PM.',
    );
  });
});

it('keeps another day in the headline', () => {
  const answer = NO_PLAN_CASES['a deadline without any option']!.answer;
  const label = 'Arrive by 8:00 AM NT tomorrow';
  const constraintSummary = answer.constraintSummary.map((one) =>
    one.label === DEADLINE ? { ...one, label } : one,
  );
  expect(noPlanReason({ ...answer, binding: [label], constraintSummary }).headline).toBe(
    "You can't make it by 8:00 AM tomorrow",
  );
});

describe('"You can\'t make it"', () => {
  const { answer } = NO_PLAN_CASES['a deadline without any option']!;
  const says = (more: Partial<typeof answer>) => {
    const { headline, sentence } = noPlanReason({ ...answer, ...more });
    return [headline, sentence];
  };
  const PROVEN = ["You can't make it by 3:40 PM", 'Every plan arrives later.'];
  const NOT_PROVEN = [
    'We found no way to arrive by 3:40 PM',
    'Every plan we checked arrives later.',
  ];
  const place = (reason: 'beyond_candidate_limit' | 'ranked_lower') => ({
    ...{ name: 'A cafe', label: 'Coffee', category: 'coffee' as const },
    ...{ reasons: [reason], explanation: 'The reason in words.' },
  });
  const optional = answer.constraintSummary.map((one) =>
    one.kind === 'stop' ? { ...one, strength: 'prefer' as const } : one,
  );

  it('is said when every plan with every place was checked', () => {
    expect(says({})).toEqual(PROVEN);
    expect(says({ rejected: [place('ranked_lower')] })).toEqual(PROVEN);
  });

  it.each<[string, Partial<typeof answer>]>([
    ['a plan was only estimated', { counts: { evaluated: 4, verified: 3 } }],
    ['a place in the list was not compared', { rejected: [place('beyond_candidate_limit')] }],
    ['places that the list does not show were not', { notCompared: ['Coffee: and 2 more'] }],
    ['no plan without the optional stop was compared', { constraintSummary: optional }],
  ])('is not said when %s', (_, more) => {
    expect(says(more)).toEqual(NOT_PROVEN);
  });

  it('is said with an optional stop when plans without it were compared too', () => {
    expect(says({ constraintSummary: optional, objective: 'fewest_stops' })).toEqual(PROVEN);
  });
});

it('says "every stop open" when no single kind is always closed', () => {
  const { answer } = NO_PLAN_CASES['every place of a kind closed']!;
  const [one, ...rest] = answer.rejected;
  const mixed = [{ ...one!, reasons: ['ranked_lower' as const] }, ...rest];
  expect(noPlanReason({ ...answer, rejected: mixed }).headline).toBe(
    'We found no plan with every stop open',
  );
});

it('goes back to the words of the request', () => {
  const change = vi.fn();
  const { answer } = NO_PLAN_CASES['no place found']!;
  render(<NoPlanView answer={answer} onOpen={none} onChangeRequest={change} />);
  const button = [...document.querySelectorAll('button')].find(
    (b) => b.textContent === 'Change your request',
  );
  act(() => button?.click());
  expect(change).toHaveBeenCalledOnce();
});
