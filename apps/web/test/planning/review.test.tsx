// @vitest-environment jsdom
// Review, the last look before a trip is confirmed: everything to know is there once, every state of
// a requirement has its own mark and words, and what can go wrong is said above the two buttons.
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConstraintSummary, PlanStop, PlanTurnResponse } from '@wayfinder/shared';
import { Itinerary } from '../../src/planning/Itinerary';
import { ReviewView } from '../../src/planning/ReviewView';
import type { PlanAnswer } from '../../src/planning/types';
import { fuelCafePlan, winnerWithAlternatives } from '../fixtures/increment2';
import { hasButton, mountApp, pass, press, unmountApp } from '../navigationHelpers';
import { cleanup, render } from '../ui/helpers';
import { pickStart, plan, planningApi } from './planningHelpers';

const CLOSED = 'The Rooms looks closed at 5:26 AM. You can still go.';
const HOURS = 'Opening hours not verified for Stop 1.';
const EXTRA = 'You did not mention a gas station. Check this stop before you confirm.';
const LONG = 'This is a long drive: 690 km, 7 h 12 min. Check that it is the right place.';

const show = (more: Partial<PlanAnswer>) => {
  const answer: PlanAnswer = { ...fuelCafePlan(), ...more };
  render(<ReviewView variant={answer} timeZone={answer.timeZone} notes={answer.notes} />);
};
const texts = (selector: string) =>
  [...document.querySelectorAll(selector)].map((part) =>
    part.textContent.replaceAll('\u00a0', ' ').replaceAll('Place name from Google: ', ''),
  );
const times = (words: string) => document.body.textContent.split(words).length - 1;

describe('the page', () => {
  afterEach(cleanup);

  it('shows every warning in amber and every note, word for word, and none twice', () => {
    show({
      warnings: [CLOSED, HOURS, EXTRA],
      checkBeforeConfirm: [EXTRA, CLOSED],
      notes: [LONG, HOURS],
      note: LONG,
    });
    // What to check comes first.
    expect(texts('.wf-know-warning')).toEqual([EXTRA, CLOSED, HOURS]);
    for (const said of [EXTRA, CLOSED, HOURS, LONG]) expect(times(said), said).toBe(1);
    expect(document.querySelector('.wf-know details, details .wf-know')).toBeNull();
    expect(document.querySelectorAll('.wf-know-warning > svg')).toHaveLength(3);
  });

  it('has a wish that is not met with the requirements, once and not in amber', () => {
    const warning = 'Preference not met: Coffee stop. Optional, left out.';
    show({
      warnings: [warning, HOURS],
      constraintSummary: [
        {
          kind: 'stop',
          strength: 'prefer',
          status: 'not_satisfied',
          label: 'Coffee stop',
          note: 'Optional, left out.',
        },
      ],
    });
    expect(texts('.wf-know-warning')).toEqual([HOURS]);
    expect(texts('.wf-review-end li')).toEqual([
      'Coffee stop (preferred): Not met Optional, left out.',
    ]);
    expect(times('Optional, left out.')).toBe(1);
  });

  it('has nothing to know when there is nothing', () => {
    show({ warnings: [], notes: [] });
    expect(document.querySelector('.wf-know')).toBeNull();
  });

  it('gives a check only to what is met, and to everything else its own words', () => {
    const item = (more: Partial<ConstraintSummary>): ConstraintSummary => ({
      kind: 'stop',
      strength: 'must',
      status: 'satisfied',
      label: 'Pharmacy stop',
      ...more,
    });
    show({
      constraintSummary: [
        item({}),
        item({ strength: 'prefer', label: 'Coffee stop' }),
        item({ kind: 'max_detour', strength: 'always', label: 'Route from Google' }),
        item({ strength: 'prefer', status: 'not_satisfied', label: 'Quiet road' }),
        item({ status: 'unknown', label: 'Accessible entrance', note: HOURS }),
        item({ status: 'not_applied', label: 'No tolls' }),
        item({ strength: 'unsupported', label: 'Sea view' }),
        item({ label: 'Diesel', preference: 'fuel_type' }),
        item({ label: 'Tolls avoided', strength: 'prefer', preference: 'avoid_tolls' }),
      ] as ConstraintSummary[],
    });
    const lines = [...document.querySelectorAll('.wf-review-end .wf-status-list li')].map(
      (line) => ({
        words: line.textContent,
        mark: line.querySelector('svg')?.innerHTML ?? '',
      }),
    );
    const of = (words: string) => {
      const line = lines.find((one) => one.words.startsWith(words));
      if (!line) throw new Error(`no line "${words}"`);
      return line;
    };
    const check = of('Pharmacy stop, as you asked').mark;
    for (const met of [
      'Coffee stop, as you preferred',
      'Route from Google · always checked',
      'Diesel, required',
      'Tolls avoided, preferred',
    ]) {
      expect(of(met).mark, met).toBe(check);
    }
    for (const open of [
      'Quiet road (preferred): ',
      'Accessible entrance (required): ',
      'No tolls (required): Not judged',
      'Sea view (',
    ]) {
      expect(of(open).mark, open).not.toBe(check);
      expect(of(open).words).not.toContain('as you');
    }
    expect(of('Accessible entrance').words).toContain(HOURS);
    expect(lines).toHaveLength(9);
    expect(document.body.textContent).toContain('From your preferences');
  });

  it('lists the trip in its order, with the street, and marks a stop that was not asked for', () => {
    const { stops } = fuelCafePlan();
    show({
      stops: stops.map((stop, i) =>
        i === 0
          ? { ...stop, notInRequest: true, shortAddress: "52 Kenmount Rd, St. John's" }
          : stop,
      ),
    });
    const rows = [...document.querySelectorAll('ol[aria-label=Stops] > li')];
    expect(rows).toHaveLength(3);
    const [first, second] = rows;
    expect(first?.querySelector('.wf-review-meta')?.textContent).toMatch(
      /^Gas station · 52 Kenmount Rd · /,
    );
    expect(first?.querySelector('.wf-review-meta')?.textContent).not.toContain("St. John's");
    expect(first?.textContent).toContain('Not in your request');
    expect(second?.textContent).not.toContain('Not in your request');
    expect(document.querySelector('.wf-review-trip')?.textContent).toMatch(/^Leave now/);
  });

  it('shows every status of every place, with the icon and the words of the plans', () => {
    const [fuel, cafe, mall] = fuelCafePlan().stops as [PlanStop, PlanStop, PlanStop];
    const need = 'wheelchair_entrance' as const;
    const stops: PlanStop[] = [
      { ...fuel, hours: 'not_verified' },
      { ...cafe, accessibility: [{ need, status: 'yes' }] },
      { ...mall, hours: 'closed_at_arrival', accessibility: [{ need, status: 'unknown' }] },
    ];
    show({ stops });
    const lines = (row: Element) =>
      [...row.querySelectorAll('.wf-review-status > p')].map((line) => ({
        text: line.textContent.replaceAll('\u00a0', ' '),
        icon: line.querySelector('svg')?.innerHTML,
      }));
    // Each label is in the row of its own place.
    const shown = [...document.querySelectorAll('ol[aria-label=Stops] > li')].map(lines);
    expect(shown.map((row) => row.map(({ text }) => text))).toEqual([
      ['Hours not known'],
      ['Openuntil 10:00 PM', 'Accessible entrance'],
      ['Closed', 'Accessible entrance unknown'],
    ]);
    const answer = { ...fuelCafePlan(), stops };
    cleanup();
    render(<Itinerary variant={answer} timeZone={answer.timeZone} />);
    act(() => document.querySelectorAll<HTMLElement>('.wf-expand').forEach((one) => one.click()));
    const plans = [...document.querySelectorAll('.wf-stop-card')].map((card) =>
      [...card.querySelectorAll('.wf-hours, .wf-status-line')].map((line) => ({
        text: line.textContent.replaceAll('\u00a0', ' '),
        icon: line.querySelector('svg')?.innerHTML,
      })),
    );
    expect(shown).toEqual(plans);
  });

  it('keeps the box of a warning that a place is closed, beside its label', () => {
    const { stops } = fuelCafePlan();
    show({
      warnings: [CLOSED],
      stops: [
        ...stops.slice(0, -1),
        { ...stops.at(-1)!, hours: 'closed_at_arrival', openTimes: [] },
      ],
    });
    expect(texts('.wf-know-warning')).toEqual([CLOSED]);
    expect(texts('.wf-hours').at(-1)).toBe('Closedtoday');
  });

  it('says once that the stops are open, at each stop, and once to a screen reader', () => {
    show({});
    expect(document.querySelector('.wf-review-end')?.textContent).not.toContain('Stops open');
    for (const status of document.querySelectorAll('.wf-review-status > p, .wf-leg')) {
      expect(status.getAttribute('aria-hidden')).toBe('true');
    }
    expect(texts('.wf-leg')).toEqual([
      '4 min drive · 2.6 km',
      '3 min drive · 2.0 km',
      '2 min drive · 1.3 km',
    ]);
  });

  it('does not repeat all numbers in one long sentence', () => {
    show({});
    expect(document.body.textContent).not.toContain(fuelCafePlan().explanation);
  });
});

describe('in the app', () => {
  afterEach(() => {
    unmountApp();
    vi.unstubAllGlobals();
  });
  async function open(answer: PlanTurnResponse = winnerWithAlternatives()) {
    const api = planningApi(answer);
    mountApp();
    await pickStart();
    await plan('Avalon Mall with a gas stop and a coffee');
    return api;
  }
  /** The answer to a confirmation only. */
  function confirmWith(answer: () => Response | Promise<Response>) {
    const before = globalThis.fetch;
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      path.endsWith('/confirm') ? Promise.resolve(answer()) : before(path, init),
    );
  }
  const failed = (code: string, status: number) => () =>
    Response.json({ error: { code, message: 'No.' } }, { status });
  const button = (name: string) =>
    [...document.querySelectorAll('button')].find((one) => one.textContent === name);
  const held = () => document.querySelector('.wf-held')?.textContent;
  const chosen = () =>
    [...document.querySelectorAll('[role=radio]')].findIndex(
      (row) => row.getAttribute('aria-checked') === 'true',
    );

  it('says that nothing is saved and until when, above the two buttons, without a request bar', async () => {
    await open();
    expect(document.querySelector('.wf-top-bar')).not.toBeNull();
    await press('Review trip');
    expect(held()).toMatch(/^Nothing is saved yet\. This plan is held until \d+:\d\d [AP]M NT\.$/);
    const foot = document.querySelector('.wf-held')?.parentElement;
    expect([...(foot?.children ?? [])].map((part) => part.textContent)).toEqual([
      held(),
      'Confirm and start',
      'Save for later',
    ]);
    expect(document.querySelector('.wf-top-bar')).toBeNull();
  });

  it('goes back to the plans with the same plan', async () => {
    const api = await open();
    act(() => document.querySelectorAll<HTMLElement>('[role=radio]')[1]?.click());
    await press('Review trip');
    // In the place of the wordmark.
    expect(button('Back to plans')?.closest('.wf-panel-header')).not.toBeNull();
    await press('Back to plans');
    expect(chosen()).toBe(1);
    expect(document.querySelector('.wf-back-slot')?.children).toHaveLength(0);
    expect(api.sent('/confirm')).toEqual([]);
  });

  it.each([
    ['expired', 'proposal_expired', 409],
    ['changed', 'plan_mismatch', 409],
  ])('offers to plan again when the plan has %s, and nothing else', async (_, code, status) => {
    await open();
    await press('Review trip');
    confirmWith(failed(code, status));
    await press('Save for later');
    await pass();
    expect(document.body.textContent).toContain('This plan changed or expired');
    expect(hasButton('Plan again')).toBe(true);
    expect([button('Confirm and start')?.disabled, button('Save for later')?.disabled]).toEqual([
      true,
      true,
    ]);
    expect(held()).toBeUndefined();
    expect(button('Back to plans')?.disabled).toBe(false);
  });

  it('says what went wrong, and does not claim then that nothing is saved', async () => {
    await open();
    await press('Review trip');
    confirmWith(() => Promise.reject(new TypeError('offline')));
    await press('Save for later');
    await pass();
    expect(document.querySelector('[role=alert]')?.textContent).toContain('Retry');
    expect(held()).toBeUndefined();
    expect(button('Save for later')?.disabled).toBe(false);
  });

  it('cannot be left or pressed again while it saves', async () => {
    await open();
    await press('Review trip');
    let answer: (response: Response) => void = () => undefined;
    confirmWith(() => new Promise((resolve) => (answer = resolve)));
    await press('Save for later');
    expect(button('Saving…')?.getAttribute('aria-busy')).toBe('true');
    for (const name of ['Saving…', 'Confirm and start', 'Back to plans']) {
      expect(button(name)?.disabled, name).toBe(true);
    }
    answer(
      Response.json({
        tripId: '7d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f',
        revision: 1,
        status: 'confirmed',
      }),
    );
    await pass(300);
    expect(document.body.textContent).toContain('Trip saved');
    // The same frame: the card stays, and the request bar does not come back.
    expect(document.querySelector('.wf-planning-card')).not.toBeNull();
    expect(document.querySelector('.wf-top-bar')).toBeNull();
    expect(hasButton('Back to plans')).toBe(false);
  });
});
