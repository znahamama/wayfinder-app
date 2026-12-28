// @vitest-environment jsdom
// The screen while a trip is planned, in the real App: each part comes with its step and never
// before it, the answer opens at once, and its route draws itself once. jsdom has no layout: what
// overlaps is in e2e/planningLive.spec.ts.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanStep, PlanTurnResponse } from '@wayfinder/shared';
import {
  locatedClarification,
  mappedAlternatives,
  mappedPlan,
  noFeasiblePlan,
} from '../fixtures/increment2';
import { clickableMarkers, lines, marker } from '../map/mapMock';
import { mountApp, pass, press, text, unmountApp } from '../navigationHelpers';
import { css, rule } from '../ui/helpers';
import { MOTION_MS, ROAD_STYLE, ROUTE_STYLE } from '../../src/ui/tokens';
import { COMPARING, FOUND, ROAD, STOPS, UNDERSTOOD, lineStream } from './lineStream';
import { composer, pickStart, plan, planningApi, type } from './planningHelpers';

vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
});
vi.mock('@vis.gl/react-google-maps', async () => (await import('../map/mapMock')).mapMock());

const REQUEST = 'Take me to Signal Hill with a gas stop';
const START_AT = { lat: 47.5738, lng: -52.7329 };
let stream: ReturnType<typeof lineStream>;
let api: ReturnType<typeof planningApi>;

beforeEach(() => void (stream = lineStream()));
afterEach(() => {
  unmountApp();
  vi.restoreAllMocks();
});

const calm = () => vi.stubGlobal('matchMedia', () => ({ matches: true }));
async function start(less = false) {
  api = planningApi(mappedPlan(), START_AT);
  if (less) calm();
  api.answer = () => stream.response;
  mountApp();
  await pickStart();
  await plan(REQUEST);
}
/** Without any time passing. */
async function steps(...all: PlanStep[]) {
  for (const step of all) stream.step(step);
  await pass();
}
async function answer(response: PlanTurnResponse) {
  stream.answer(response);
  await pass();
}

const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
/** As it is seen: without the words that tell a screen reader whose name it is. */
function seen(element: Element | null | undefined): string {
  const copy = element?.cloneNode(true) as HTMLElement | undefined;
  copy?.querySelectorAll('.wf-sr-only').forEach((hidden) => hidden.remove());
  return copy?.textContent.replace(/\s+/g, ' ') ?? '';
}
const rows = () =>
  all('.wf-planning-row').map((row) => {
    const state = /wf-planning-row--(\w+)/.exec(row.className)?.[1];
    return `${state} ${seen(row)}`;
  });
const title = () => seen(document.querySelector('.wf-planning-title'));
const pills = () => all('.wf-understood li').map((pill) => pill.textContent);
const foundStops = () => all('.wf-found-stop:not(.wf-leaving)');
const destinations = () => all('.wf-spot--destination:not(.wf-leaving)');
/** Under every route. */
const road = () => lines().find((line) => line.dataset.z === `${ROAD_STYLE.zIndex}`);
const heard = () => document.getElementById('wf-announce')?.textContent;
const points = (line: HTMLElement | undefined) => Number(line?.dataset.line);

describe('while the trip is planned', () => {
  it('shows only the start before the first step, however long it takes', async () => {
    await start();
    const quiet = [
      'doing Reading your request',
      'waiting Finding your destination',
      'waiting Checking times',
    ];
    expect(rows()).toEqual(quiet);
    await pass(9000);
    expect(rows()).toEqual(quiet);
    expect(title()).toBe('Reading your request');
    expect(pills()).toEqual([]);
    expect(marker('Start').textContent).toBe('Start · Memorial University');
    expect(marker('Start').querySelector('.wf-rings')).not.toBeNull();
    expect(lines()).toHaveLength(0);
    expect([...destinations(), ...foundStops()]).toHaveLength(0);
    expect(document.querySelector('.wf-top-bar-text')?.textContent).toBe(REQUEST);
    expect(document.querySelector('.wf-top-bar-time')?.textContent).toBe('9 s · up to 10 s');
  });

  it('adds each part with its own step', async () => {
    await start();
    await steps(UNDERSTOOD);
    expect(pills()).toEqual(['To Signal Hill', 'Gas station']);
    expect(title()).toBe('Finding the best way');
    expect(destinations()).toHaveLength(0);

    await steps(FOUND);
    expect(title()).toBe('Finding the best way to Signal Hill');
    expect(destinations().map((d) => d.textContent)).toEqual(['Signal Hill']);
    expect(road()).toBeUndefined();

    await steps(ROAD);
    expect(road()).toBeDefined();
    expect(foundStops()).toHaveLength(0);

    await steps(STOPS);
    expect(foundStops()).toHaveLength(2);
    expect(all('.wf-compared')).toHaveLength(0);
    expect(rows().at(-1)).toBe('waiting Checking times');

    await steps(COMPARING);
    expect(all('.wf-compared')).toHaveLength(2);
    expect(rows()).toEqual([
      'done Read your request',
      'done Found Signal Hill',
      'done Found places for gas',
      'doing Checking times',
    ]);
  });

  it('shows everything at once when all steps come at once', async () => {
    await start();
    await steps(UNDERSTOOD, FOUND, ROAD, STOPS, COMPARING);
    expect(destinations()).toHaveLength(1);
    expect(foundStops()).toHaveLength(2);
    expect(rows().at(-1)).toBe('doing Checking times');
  });

  it('draws the road in 350 ms, by its length', async () => {
    await start();
    await steps(UNDERSTOOD, FOUND, ROAD);
    expect(points(road())).toBeLessThan(3);
    await pass(MOTION_MS.road + 50);
    expect(points(road())).toBe(3);
    expect(MOTION_MS.road).toBe(350);
  });

  it('gives several places a pin each, and lets what is cleared fade', async () => {
    await start();
    await steps(UNDERSTOOD, FOUND, ROAD, STOPS);
    await pass(500);
    const several: PlanStep = {
      kind: 'destination',
      places: [
        { name: 'Avalon Mall', location: { lat: 47.5605, lng: -52.7541 } },
        { name: 'Village Mall', location: { lat: 47.53, lng: -52.75 } },
      ],
    };
    await steps(several);
    expect(all('.wf-result-pin--found')).toHaveLength(2);
    expect(rows()[1]).toBe('doing 2 places match');
    expect(all('.wf-leaving').length).toBeGreaterThan(0);
    expect(foundStops()).toHaveLength(0);
    await pass(MOTION_MS.leave + 20);
    expect(all('.wf-leaving')).toHaveLength(0);
    expect(road()).toBeUndefined();
  });

  it('says the destination once, and neither the rows nor the seconds', async () => {
    await start();
    expect(document.querySelector('.wf-planning-now')?.getAttribute('role')).toBe('status');
    expect(heard()).toBe('');
    await steps(UNDERSTOOD);
    expect(heard()).toBe('');
    await steps(FOUND);
    expect(heard()).toBe('Found Signal Hill');
    await steps(ROAD, STOPS, COMPARING);
    await pass(2000);
    expect(heard()).toBe('Found Signal Hill');
    expect(document.querySelector('.wf-top-bar-time')?.getAttribute('aria-hidden')).toBe('true');
    expect(all('.wf-planning-card [role=status]')).toHaveLength(1);
    await answer(mappedPlan());
    expect(heard()).toBe('');
  });

  it('shows a name from Google as plain text', async () => {
    await start();
    const name = 'Hill <img src=x>';
    await steps({ kind: 'destination', places: [{ name, location: START_AT }] });
    expect(title()).toBe(`Finding the best way to ${name}`);
    expect(document.querySelector('img[src=x]')).toBeNull();
  });

  it.each<[string, () => Promise<void> | void]>([
    ['"Enter addresses instead"', () => press('Enter addresses instead')],
    ['an error', () => stream.end()],
  ])('is over with %s, and a late step changes nothing', async (_, stop) => {
    await start();
    await steps(UNDERSTOOD, FOUND);
    await stop();
    await pass();
    await pass(MOTION_MS.leave + 20);
    expect(all('.wf-planning-card')).toHaveLength(0);
    expect(all('.wf-spot--destination')).toHaveLength(0);
    expect(composer()?.value).toBe(REQUEST);
    expect(api.sent('/ai/plan-turn')).toHaveLength(1);
  });

  it('drops the steps of an earlier request', async () => {
    await start();
    const earlier = stream;
    await press('Enter addresses instead');
    await press('Describe your trip');
    stream = lineStream();
    type(composer(), 'Take me to the mall');
    await press('Plan trip');
    earlier.step(FOUND);
    earlier.answer(mappedPlan());
    await pass(300);
    expect(rows()[0]).toBe('doing Reading your request');
    expect(destinations()).toHaveLength(0);
    expect(text()).not.toContain('Your trip to');
  });

  it('keeps nothing of the steps in the tab', async () => {
    await start();
    await steps(UNDERSTOOD, FOUND, ROAD, STOPS);
    expect(JSON.stringify({ ...sessionStorage, ...localStorage })).not.toContain('47.57');
  });
});

describe('the answer', () => {
  const chosen = () => lines().find((l) => l.dataset.color === ROUTE_STYLE.selected.strokeColor);
  const others = () => lines().filter((l) => l.dataset.color === ROUTE_STYLE.other.strokeColor);
  const whole = () => {
    const drawn = points(chosen());
    return (
      drawn === full && Number(others()[0]?.dataset.opacity) === ROUTE_STYLE.other.strokeOpacity
    );
  };
  let full = 0;
  /** The number of points of the whole route, from an answer that is not drawn. */
  beforeEach(async () => {
    api = planningApi(mappedAlternatives(), START_AT);
    calm();
    mountApp();
    await pickStart();
    await plan(REQUEST);
    full = points(chosen());
    unmountApp();
  });

  async function open() {
    await start();
    await steps(UNDERSTOOD, FOUND, ROAD, STOPS, COMPARING);
    await answer(mappedAlternatives());
  }

  it('opens at once, in the middle of whatever still moves', async () => {
    await open();
    expect(text()).toContain('Your trip to');
    expect(all('.wf-planning-rows, .wf-planning-title')).toHaveLength(0);
    expect(whole()).toBe(false);
    await pass(MOTION_MS.leave + 20);
    expect(all('.wf-spot, .wf-found-stop, .wf-rings')).toHaveLength(0);
    expect(road()).toBeUndefined();
  });

  it('draws its route once, in at most 700 ms', async () => {
    await open();
    expect(points(chosen())).toBeLessThanOrEqual(full);
    expect(all('.wf-fading-in').length).toBeGreaterThan(0);
    expect(MOTION_MS.route).toBeLessThanOrEqual(700);
    await pass(MOTION_MS.route + 20);
    expect(whole()).toBe(true);
    expect(all('.wf-fading-in')).toHaveLength(0);
  });

  it.each<[string, () => void]>([
    ['a click', () => document.body.click()],
    [
      'a key',
      () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })),
    ],
    [
      'a press on the map',
      () =>
        document
          .querySelector('[data-map]')
          ?.dispatchEvent(new Event('pointerdown', { bubbles: true })),
    ],
    [
      'the wheel',
      () =>
        document.querySelector('[data-map]')?.dispatchEvent(new Event('wheel', { bubbles: true })),
    ],
  ])('is finished at once by %s', async (_, act_) => {
    await open();
    expect(whole()).toBe(false);
    act(act_);
    expect(whole()).toBe(true);
  });

  it('does not draw again for another option, nor on the way back from Review or History', async () => {
    await open();
    await pass(1000);
    act(() =>
      clickableMarkers()
        .find((m) => m.querySelector('.wf-bubble:not(.wf-bubble--selected)'))
        ?.click(),
    );
    expect(whole()).toBe(true);
    expect(all('.wf-fading-in')).toHaveLength(0);
    await press('Review trip');
    await press('Back to plans');
    expect(whole()).toBe(true);
    await press('History');
    await press('Back to planning');
    expect(whole()).toBe(true);
    expect(all('.wf-fading-in')).toHaveLength(0);
  });

  it('does not draw again after "Optimize for"', async () => {
    await open();
    await pass(1000);
    const others_ = fetch;
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      path.endsWith('/rerank')
        ? Promise.resolve(
            Response.json({
              ...mappedAlternatives(),
              proposalId: 'aaaaaaaa-6a52-4b8f-9f0e-7a112f4f3f1f',
              objective: 'fewest_stops',
            }),
          )
        : others_(path, init),
    );
    const select = document.querySelector<HTMLSelectElement>('.wf-optimize select')!;
    act(() => {
      select.value = 'fewest_stops';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await pass();
    expect(document.querySelector<HTMLSelectElement>('.wf-optimize select')?.value).toBe(
      'fewest_stops',
    );
    expect(whole()).toBe(true);
    expect(all('.wf-fading-in')).toHaveLength(0);
  });

  it('draws again for the next new answer', async () => {
    await open();
    await pass(1000);
    await press('Edit');
    stream = lineStream();
    await press('Plan trip');
    await answer(mappedAlternatives());
    expect(whole()).toBe(false);
  });

  it('gives the same pins their numbers when it is a question', async () => {
    const question = locatedClarification();
    const places = question.options.flatMap(({ name, location }) =>
      location ? [{ name, location }] : [],
    );
    await start();
    await steps(UNDERSTOOD, { kind: 'destination', places });
    const pins = all('.wf-result-pin');
    expect(pins).toHaveLength(2);
    expect(all('.wf-result-pin-number')).toHaveLength(0);
    await answer(question);
    expect(all('.wf-result-pin-number').map((n) => n.textContent)).toEqual(['1', '3']);
    expect(clickableMarkers()).toHaveLength(2);
    expect(all('.wf-leaving')).toHaveLength(0);
  });

  it('opens "no plan" as before', async () => {
    await start();
    await steps(UNDERSTOOD, FOUND, ROAD);
    await answer(noFeasiblePlan());
    expect(text()).toContain('We found no way to arrive by 3:10 PM');
    await pass(MOTION_MS.leave + 20);
    expect(all('.wf-spot--destination')).toHaveLength(0);
  });

  it('works from plain JSON without any step', async () => {
    api = planningApi(mappedAlternatives(), START_AT);
    mountApp();
    await pickStart();
    await plan(REQUEST);
    expect(text()).toContain('Your trip to');
    expect(whole()).toBe(false);
    await pass(MOTION_MS.route + 20);
    expect(whole()).toBe(true);
  });
});

describe('with reduced motion', () => {
  it('has every part in its place at once, and takes it away at once', async () => {
    await start(true);
    await steps(UNDERSTOOD, FOUND, ROAD, STOPS, COMPARING);
    expect(points(road())).toBe(3);
    expect(destinations()).toHaveLength(1);
    expect(foundStops()).toHaveLength(2);
    await answer(mappedAlternatives());
    expect(all('.wf-spot, .wf-found-stop, .wf-leaving, .wf-fading-in')).toHaveLength(0);
    expect(road()).toBeUndefined();
  });

  it('shows no ring: a ring is only there while it is animated', () => {
    expect(rule(css('styles/live.css'), '.wf-rings > span')).toContain('opacity: 0');
    const base = css('styles/base.css');
    expect(base.slice(base.indexOf('prefers-reduced-motion'))).toMatch(
      /animation[\w-]*: .*!important/,
    );
  });
});

it('animates transform and opacity only', () => {
  const frames = [...css('styles/live.css').matchAll(/@keyframes [\w-]+ \{([\s\S]*?)\n\}/g)];
  expect(frames.length).toBeGreaterThan(0);
  for (const [, body = ''] of frames) {
    for (const [, property] of body.matchAll(/^\s+([\w-]+):/gm)) {
      expect(['transform', 'opacity']).toContain(property);
    }
  }
});
