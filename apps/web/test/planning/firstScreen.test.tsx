// @vitest-environment jsdom
// [UX-01] The first screen: one block with the two first actions, in the order they always had, and
// only claims that are true. With the real App and the real style sheets.
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanTurnResponse } from '@wayfinder/shared';
import { fuelCafePlan, trace } from '../fixtures/increment2';
import { addStyles, hasButton, mountApp, pass, press, unmountApp } from '../navigationHelpers';
import { css, rule } from '../ui/helpers';
import { composer, field, pickStart, plan, planningApi } from './planningHelpers';

vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: () => null,
  useMap: () => null,
  useMapsLibrary: () => null,
}));

const REQUEST = 'Avalon Mall with a gas stop';
const refused: PlanTurnResponse = {
  kind: 'cannot_plan',
  reason: 'no_verified_place',
  message: 'I could not confirm a place. Check the name, or use Pick stops yourself.',
  trace: trace(),
};

let api: ReturnType<typeof planningApi>;
beforeEach(() => {
  api = planningApi(fuelCafePlan());
});
afterEach(unmountApp);
async function open(): Promise<void> {
  mountApp();
  addStyles();
  await pass();
}

const one = (selector: string): Element => {
  const found = document.querySelectorAll(selector);
  if (found.length !== 1 || !found[0]) throw new Error(`${found.length} of ${selector}`);
  return found[0];
};
function shown(element: Element | null): boolean {
  for (let el = element; el; el = el.parentElement) {
    if (getComputedStyle(el).display === 'none') return false;
  }
  return element !== null;
}
/** Each one comes before the next in the document. */
function expectOrder(...elements: Element[]): void {
  elements.slice(1).forEach((element, i) => {
    const before = elements[i]?.compareDocumentPosition(element) ?? 0;
    expect(before & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
}
/** The words on the pill, and the request that it writes. */
const EXAMPLES = [
  [
    'Memorial to the mall, coffee on the way',
    'Take me from Memorial University to the Avalon Mall and stop for coffee on the way',
  ],
  ['Signal Hill in 40 min, gas on the way', 'Get me to Signal Hill in 40 minutes with a gas stop'],
  ['The Rooms with a pharmacy stop', 'Take me to The Rooms and stop at a pharmacy on the way'],
] as const;
const shortMap = () => document.querySelector('.wf-start-stage') !== null;

describe('the first screen', () => {
  it('has every label, in the same order, and can be used at once', async () => {
    await open();
    const title = one('.wf-screen-title');
    expect(title.textContent).toBe('Where to?');
    expect(one('.wf-screen-sub').textContent).toBe(
      "Say it the way you would to a friend. Wayfinder finds real places and checks each plan's timing before you go.",
    );
    expect(one('.wf-origin .wf-card-title').textContent).toBe('Start');
    expect(hasButton('Use my location')).toBe(true);
    expect(composer()?.closest('label')?.textContent).toContain('Describe your trip');
    expect(composer()?.rows).toBe(2);
    expect(document.querySelector('.wf-missing')).toBeNull();
    expect(hasButton('Plan trip')).toBe(true);
    expectOrder(
      title,
      one('.wf-mode-switch'),
      one('.wf-composer textarea'),
      one('.wf-origin'),
      field('Search for a starting place'),
      one('.wf-action-group'),
      one('.wf-examples'),
      one('.wf-start-facts'),
    );
    expect(document.activeElement).toBe(document.body);
  });

  it('claims only the three approved things, as plain text', async () => {
    await open();
    const facts = one('.wf-start-facts');
    expect([...facts.children].map((item) => item.textContent)).toEqual([
      'Real places from Google',
      'Routes checked before you confirm',
      'A trip is saved only when you confirm',
    ]);
    expect(facts.querySelector('a, button')).toBeNull();
  });

  it('has three short examples that write a whole request, which a screen reader hears', async () => {
    await open();
    const pills = [...one('.wf-examples').children];
    expect(pills.map((pill) => [pill.textContent, pill.getAttribute('aria-label')])).toEqual(
      EXAMPLES,
    );
    for (const [, request] of EXAMPLES) {
      await press(request);
      expect(composer()?.value).toBe(request);
    }
  });

  it('asks the server only for the trips, once', async () => {
    await open();
    const paths = api.calls.map(({ path }) => path);
    const known = ['/api/v1/health', '/api/v1/me', '/dev/fault'];
    expect(paths.filter((path) => !known.includes(path))).toEqual(['/api/v1/trips']);
  });

  it('adds no animation or transition', () => {
    const sheet = css('styles/planning.css');
    const added = sheet.slice(sheet.indexOf('/* A GPS start: its line'));
    expect(added).toContain('.wf-hero');
    expect(added).not.toMatch(/animation|transition|@keyframes/);
    const base = css('styles/base.css');
    const reduced = base.slice(base.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced).toContain('transition: none !important');
    expect(reduced).toContain('animation: none !important');
  });
});

describe('the grouped card', () => {
  it('holds Start and the request in "Describe your trip"', async () => {
    await open();
    const card = one('.wf-start-card');
    expect(card.closest('.wf-hero')).not.toBeNull();
    expect(card.contains(composer())).toBe(true);
    expect(shown(composer())).toBe(true);
    expect(rule(css('styles/planning.css'), '.wf-start-request')).toContain('border-bottom');
  });

  /** What Tab reaches in the panel, in its order. No style moves a part or changes the order. */
  const stops = () =>
    [...one('.wf-shell-panel').querySelectorAll<HTMLElement>('button, input, textarea')]
      .filter((el) => shown(el) && !el.matches(':disabled') && el.tabIndex >= 0)
      .map((el) => (el.matches('textarea, input') ? el.tagName : (el.textContent ?? '')));
  const PILLS = EXAMPLES.map(([words]) => words);

  it('is reached with Tab from the request to the start, "Plan trip" and the examples', async () => {
    await open();
    const from = (list: string[]) => list.slice(list.indexOf('TEXTAREA'));
    expect(stops().slice(0, 4)).toEqual([
      'Preferences',
      'History',
      'Describe your trip',
      'Pick stops yourself',
    ]);
    expect(from(stops())).toEqual(['TEXTAREA', 'INPUT', 'Use my location', 'Plan trip', ...PILLS]);
    await pickStart();
    await press(EXAMPLES[0][1]);
    expect(from(stops())).toEqual(['TEXTAREA', 'Change', 'Plan trip', ...PILLS]);
    const added = css('styles/planning.css').split('---- Start over the map')[1] ?? '';
    expect(added).toContain('.wf-start-column');
    expect(added).not.toMatch(/\sorder:/);
  });

  it('asks for the start in the field over the map, with the name of the field unchanged', async () => {
    await open();
    const input = field('Search for a starting place');
    expect(input.placeholder).toBe('Where are you starting from?');
    // The labels are clipped, not removed.
    const labels = /\.wf-origin-verb,[^{}]*\{([^}]*)\}/.exec(css('styles/planning.css'))?.[1];
    expect(labels).toContain('clip-path: inset(50%)');
    expect(labels).not.toMatch(/display|visibility/);
    // The dot and "From" are for the eye only: the names of the fields say it.
    expect(one('.wf-origin > .wf-origin-from').getAttribute('aria-hidden')).toBe('true');
    expect(one('.wf-origin-dot').className).toContain('wf-origin-dot--hollow');
    await pickStart();
    expect(one('.wf-origin-summary').textContent).toContain('Starting from');
    expect(one('.wf-origin > .wf-origin-from').getAttribute('aria-hidden')).toBe('true');
    expect(one('.wf-origin-dot').className).not.toContain('wf-origin-dot--hollow');
  });

  it('has "Plan trip" in the card, which is never switched off for a missing part', async () => {
    await open();
    const plan = one('.wf-action-group .wf-button--primary');
    expect(one('.wf-start-card').contains(plan)).toBe(true);
    expect(plan.matches(':disabled')).toBe(false);
    await pickStart();
    expect(plan.matches(':disabled')).toBe(false);
  });

  it('has "Plan trip" in the bar at the bottom on a phone', async () => {
    vi.stubGlobal('innerWidth', 390);
    await open();
    const bar = one('.wf-shell-action');
    expect(bar.querySelector('.wf-button--primary')?.textContent).toBe('Plan trip');
    expect(field('Search for a starting place').placeholder).toBe('Where are you starting from?');
    vi.unstubAllGlobals();
  });

  it('holds Start alone in "Pick stops yourself", with the manual panels after it in the same card', async () => {
    await open();
    await press('Pick stops yourself');
    const card = one('.wf-start-card');
    expect([...card.children].filter(shown)).toEqual([one('.wf-origin')]);
    expect(shown(one('.wf-manual'))).toBe(true);
    expect(card.contains(one('.wf-manual'))).toBe(false);
    expect(card.nextElementSibling).toBe(one('.wf-manual'));
    expect(one('.wf-start-column').contains(one('.wf-manual'))).toBe(true);
    expect(document.querySelector('.wf-examples')).toBeNull();
    expect(document.querySelector('.wf-start-facts')).toBeNull();
    // The destination has the same row: a pin and "To" for the eye, the heading for a screen reader.
    const row = one('.wf-destination');
    expect(one('.wf-destination > h2').textContent).toBe('Destination');
    expect(one('.wf-destination > .wf-origin-from').textContent).toBe('To');
    expect(one('.wf-destination > .wf-origin-from').getAttribute('aria-hidden')).toBe('true');
    expect(row.querySelector('.wf-origin-from > svg')).not.toBeNull();
    expect(row.contains(field('Search for a destination'))).toBe(true);
  });

  it('comes after an answer without a plan, which is right under the mode switch', async () => {
    api = planningApi(refused);
    await open();
    await pickStart();
    await plan(REQUEST);
    const panel = one('.wf-answer-panel');
    expect(one('.wf-mode-switch').nextElementSibling).toBe(panel);
    expect(panel.nextElementSibling).toBe(one('.wf-start-card'));
    expect(document.activeElement).toBe(panel);
  });
});

describe('the map on a phone', () => {
  it('is 30dvh with the same scroll padding on Start, and 40dvh otherwise', () => {
    const base = css('styles/base.css');
    const mobile = base.slice(base.indexOf('@media (max-width: 767px)'));
    expect(rule(mobile, 'html:has(.wf-start-stage)')).toContain('scroll-padding-top: 30dvh');
    expect(
      rule(mobile, '.wf-shell:has(.wf-start-stage) .wf-shell-map:not(:has(.map-unavailable))'),
    ).toContain('height: 30dvh');
    expect(mobile).toContain('scroll-padding-top: 40dvh');
    expect(rule(mobile, '.wf-shell-map')).toContain('height: 40dvh');
  });

  it('is short only while Start is on screen', async () => {
    await open();
    expect(shortMap()).toBe(true);
    await press('Pick stops yourself');
    expect(shortMap()).toBe(true);
    await press('Describe your trip');
    await press('History');
    expect(shortMap()).toBe(false);
    await press('Back to planning');
    await pickStart();
    let finish: (response: Response) => void = () => undefined;
    api.answer = () => new Promise<Response>((resolve) => (finish = resolve));
    await plan(REQUEST);
    expect(shortMap()).toBe(false); // planning
    finish(Response.json(fuelCafePlan()));
    await pass();
    expect(hasButton('Review trip')).toBe(true);
    expect(shortMap()).toBe(false); // plans
  });
});
