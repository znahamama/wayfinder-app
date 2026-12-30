// @vitest-environment jsdom
// A stop that is none of the kinds, such as a mall: a pin, its name, and "Stop" where others have
// their kind. It is never shown as a second destination, and a name that is missing is said.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NavigationView, PlanStep, PlanStop } from '@wayfinder/shared';
import { theStops } from '../../src/lib/copy';
import { noPlanReason, optionTitle } from '../../src/lib/noPlan';
import { placeSpoken } from '../../src/planning/Itinerary';
import { NO_FACTS, withStep } from '../../src/planning/planningFacts';
import { planningRows } from '../../src/planning/planningRows';
import { ReviewView } from '../../src/planning/ReviewView';
import { stopMeta } from '../../src/planning/StopCard';
import type { NoPlanAnswer, PlanAnswer } from '../../src/planning/types';
import { TripCard } from '../../src/trip/TripCard';
import { mappedPlan, tripViewArrived } from '../fixtures/increment2';
import { DEADLINE, NO_PLAN_CASES, option, stopLine } from '../fixtures/noPlan';
import { marker } from '../map/mapMock';
import { mountApp, press, text, unmountApp } from '../navigationHelpers';
import { cleanup, render } from '../ui/helpers';
import { pickStart, plan, planningApi } from './planningHelpers';

vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
});
vi.mock('@vis.gl/react-google-maps', async () => (await import('../map/mapMock')).mapMock());
afterEach(() => {
  unmountApp();
  cleanup();
});

const NAME = 'Village Shopping Centre';
const NOTE = 'You mentioned "Village Mall", but it was not planned as a stop.';

/** The plan of the fixtures, with the mall in the place of the gas station. */
function mallPlan(more: Partial<PlanAnswer> = {}): PlanAnswer {
  const answer = mappedPlan();
  const [first, ...others] = answer.stops;
  if (!first) throw new Error('the fixture has stops');
  const mall: PlanStop = { ...first, name: NAME, stopMinutes: 20 };
  delete mall.category;
  return { ...answer, stops: [mall, ...others], ...more };
}
const [MALL, , END] = mallPlan().stops as [PlanStop, PlanStop, PlanStop];

describe('a stop without a kind', () => {
  it('is a stop with the length of its visit, and the last place is the destination', () => {
    expect(stopMeta(MALL, false)).toBe('Stop · 20 min stop (app estimate)');
    expect(stopMeta(END, true)).toBe('Destination');
    expect(placeSpoken(MALL, undefined, MALL.arrivalIso, 'America/St_Johns')).toMatch(
      /^, arrive .+20 min.+leave /,
    );
  });

  it('has a marker of its own, and takes none from the other stops', async () => {
    planningApi(mallPlan());
    mountApp();
    await pickStart();
    await plan('Take me to Avalon Mall, stop at Village Mall and get coffee');
    expect(marker('Stop 1').title).toMatch(RegExp(`^Stop 1, ${NAME}, arrive `));
    expect(marker('Stop 2').title).toMatch(/^Stop 2, Kittiwake Coffee, Coffee, arrive /);
    await press('Review trip');
    expect(text()).toContain('Stop · ');
  });

  it('has no kind on the card of the trip', () => {
    const view = tripViewArrived();
    const { nextStop } = view;
    if (!nextStop) throw new Error('the fixture has a next stop');
    const now: NavigationView = {
      ...view,
      nextStop: { ...nextStop, kind: 'stop', category: null, name: NAME, label: 'Village Mall' },
    };
    render(<TripCard view={now} />);
    expect(document.querySelector('.wf-eyebrow')?.textContent).toBe('Next stop');
    expect(document.querySelector('.wf-trip-meta')?.textContent).toMatch(/^Stop \d of \d$/);
  });
});

it('says above Confirm which place is missing', () => {
  const answer = mallPlan({ warnings: [NOTE], checkBeforeConfirm: [NOTE] });
  render(<ReviewView variant={answer} timeZone={answer.timeZone} notes={answer.notes} />);
  expect(document.querySelector('.wf-know-warning')?.textContent).toBe(NOTE);
});

describe('while planning', () => {
  const understood: PlanStep = {
    kind: 'understood',
    destination: 'Best Buy',
    stops: [{ typed: 'Village Mall' }, { typed: 'Esso' }, { category: 'coffee' }],
    arriveByIso: null,
    timeZone: 'America/St_Johns',
  };
  const location = { lat: 47.5, lng: -52.7 };
  const stopsRow = (places: Extract<PlanStep, { kind: 'stop_places' }>['places']) => {
    const steps: PlanStep[] = [
      understood,
      { kind: 'destination', places: [{ name: 'Best Buy', location }] },
      { kind: 'stop_places', places },
    ];
    const facts = steps.reduce(withStep, NO_FACTS);
    return planningRows(facts, new Date()).find(({ key }) => key === 'stops');
  };

  it('names only the places that were found', () => {
    expect(stopsRow([{ location, stop: 1 }])).toMatchObject({
      icon: 'map-pin',
      text: 'Found places for Village Mall',
    });
    // A gas station that was asked for by its name alone.
    const found = [{ location, stop: 2, category: 'fuel' } as const];
    expect(stopsRow([...found, { location, category: 'coffee' }])?.text).toBe(
      'Found places for Esso and coffee',
    );
  });
});

describe('without a plan', () => {
  const AT_MALL = stopLine('Stop at "Village Mall"');
  const [some] = Object.values(NO_PLAN_CASES);
  if (!some) throw new Error('the fixture has cases');
  const answer = (more: Partial<NoPlanAnswer>): NoPlanAnswer => ({
    ...some.answer,
    options: [],
    constraintSummary: [AT_MALL],
    ...more,
  });

  it('calls the stop by its name', () => {
    expect(theStops(['fuel', '"Village Mall"'])).toBe(
      'the gas stop and the stop at "Village Mall"',
    );
    const left = { ...AT_MALL, strength: 'prefer', status: 'not_satisfied' } as const;
    const skip = option('drop_stop', 8, [], { constraintSummary: [left] });
    expect(optionTitle(skip, 'America/St_Johns')).toMatch(
      /^Skip the stop at "Village Mall", arrive at /,
    );
    const late = { kind: 'deadline', strength: 'must', status: 'not_satisfied' } as const;
    const reason = noPlanReason(
      answer({
        binding: [DEADLINE],
        constraintSummary: [AT_MALL, { ...late, label: DEADLINE }],
        options: [option('relax_deadline', 22, [], { constraintSummary: [AT_MALL] })],
      }),
    );
    expect(reason.sentence).toMatch(/^With the stop at "Village Mall", the earliest we found is /);
  });

  it('says that it is closed, or what it does not have', () => {
    const rejected = (reason: 'closed_at_arrival' | 'accessibility_not_available') => [
      { label: '"Village Mall"', name: NAME, reasons: [reason], explanation: 'In words.' },
    ];
    const hours = { kind: 'opening_hours', strength: 'always', status: 'not_satisfied' } as const;
    const OPEN = 'Stops open for the whole visit';
    expect(
      noPlanReason(
        answer({
          binding: [OPEN],
          constraintSummary: [AT_MALL, { ...hours, label: OPEN }],
          rejected: rejected('closed_at_arrival'),
        }),
      ).headline,
    ).toBe('We did not find "Village Mall" open when you arrive');
    const access = { kind: 'accessibility', strength: 'must', status: 'not_applied' } as const;
    expect(
      noPlanReason(
        answer({
          binding: [
            '"Village Mall": the only place found on the way does not meet your requirements',
          ],
          constraintSummary: [AT_MALL, { ...access, label: 'Wheelchair-accessible parking' }],
          rejected: rejected('accessibility_not_available'),
        }),
      ).headline,
    ).toBe('We did not find "Village Mall" with wheelchair-accessible parking');
  });
});
